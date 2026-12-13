import { EventEmitter } from 'node:events';
import { realpath, stat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { removableFailedMessages } from './failed-messages.mjs';
import { Workspace } from './workspace.mjs';
import { DesktopTerminal } from './terminal.mjs';
import { desktopSettings, validateDesktopSettings } from './preferences.mjs';
import { checkpoints, tools, recap as recapApi } from './engine.mjs';
import { config as core, sessions, daemon, models, locks, accounts, reasoning, thinking, skills as skillApi, mcp as mcpApi } from './engine.mjs';

export const ACTIONS = new Set(['bootstrap', 'models', 'openSession', 'newSession', 'deleteSession', 'deleteFailedMessage', 'send', 'continueTask', 'skills', 'configure', 'mcp', 'useChatWorkspace', 'cancel', 'reply', 'setMode', 'setPermission', 'setSubagents', 'switchModel', 'setReasoning', 'setProtocol', 'saveProvider', 'refreshAccount', 'clearQueue']);
const permissions = ['ask', 'read-only', 'auto-edit', 'full-access'];
ACTIONS.add('recap');
ACTIONS.add('compact');
ACTIONS.add('deleteProvider');
for (const action of ['saveDesktopSettings', 'saveAgentSettings']) ACTIONS.add(action);
for (const action of ['workspaceFiles', 'previewFile', 'gitReview', 'restoreCheckpoint', 'terminalOpen', 'terminalInput', 'terminalStop']) ACTIONS.add(action);
const active = status => ['running', 'waiting', 'reconnecting'].includes(status);
export function string(value, label, max = 100000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw new Error('Invalid ' + label + '.');
  return value;
}
export function publicSession(session, cachedHistory) {
  if (!session) return null;
  const removable = cachedHistory ? null : removableFailedMessages(session);
  const history = cachedHistory ? null : [...(session.compactions || []).flatMap(item => item.history || []), ...session.history.map((turn, index) => ({ ...turn, deleteIndex: removable.has(index) ? index : undefined }))].filter(turn => !turn.compacted);
  return {
    id: session.id, cwd: session.cwd, title: session.title || (cachedHistory || history).find(turn => turn.role === 'user')?.text?.slice(0, 70) || 'New conversation',
    profile: session.profile, model: session.model, protocol: session.protocol,
    permission: session.permission || 'ask', taskMode: session.taskMode || 'edit', subagentPermission: session.subagentPermission || 'disabled',
    history: cachedHistory || history.map(turn => ({ role: turn.role, text: turn.text || '', thinking: turn.role === 'assistant' ? thinking.reasoningText(turn.native) : '', name: turn.name, callId: turn.callId, isError: turn.isError, change: turn.change, model: turn.model, provider: turn.provider, protocol: turn.protocol, source: turn.source, backgroundReports: turn.backgroundReports, interruptedResponse: turn.interruptedResponse, deleteIndex: turn.deleteIndex })),
    plan: session.plan, goal: session.goal, subagents: session.subagents, usage: session.usage,
    pendingMessages: session.pendingMessages || [], compactions: session.compactions?.length || 0,
    skills: session.skills || [], disabledSkills: session.disabledSkills || [],
    diagnostics: session.diagnostics || null, permissionAudit: (session.permissionAudit || []).slice(-50),
    requestLog: session.requestLog || [],
    backgroundTasks: session.backgroundTasks || [],
  };
}
export class DesktopBackend extends EventEmitter {
  constructor({ statePath, vault, confirm = async () => false, services = {} }) {
    super(); this.statePath = statePath; this.vault = vault; this.confirm = confirm;
    this.api = { core, sessions, daemon, models, ...services };
    this.leases = new locks.SessionLeases(); this.serial = Promise.resolve(); this.status = 'idle'; this.requests = [];
    this.account = new accounts.RouterAccount({ onChange: () => this.changed() });
    this.liveText = ''; this.liveThinking = ''; this.activity = ''; this.tool = null;
    this.terminal = new DesktopTerminal(() => this.changed());
  }
  dispatch(action, args = {}) {
    if (!ACTIONS.has(action) || !args || typeof args !== 'object' || Array.isArray(args)) return Promise.reject(new Error('Unknown desktop action.'));
    if (action === 'recap') return this.recap();
    return this.enqueue(() => this[action](args));
  }
  enqueue(work) {
    const run = this.serial.catch(() => {}).then(work);
    this.serial = run; return run;
  }
  async initialize() {
    await this.vault.initialize();
    this.preferences = await this.api.core.readJson(this.statePath, { projects: [] });
    if (!Array.isArray(this.preferences.projects)) this.preferences.projects = [];
    await this.reloadConfig();
    this.chatWorkspace = join(this.api.core.dataDir(), 'desktop-chat');
    await mkdir(this.chatWorkspace, { recursive: true });
    this.project = Object.hasOwn(this.preferences, 'project') ? this.preferences.project : this.preferences.projects[0] || null;
    await this.refreshIndex();
    if (this.settings().restoreConversation && this.preferences.sessionId && this.index.some(item => item.id === this.preferences.sessionId)) {
      try { await this.openSession({ id: this.preferences.sessionId }); }
      catch (error) { this.error = error.message; }
    }
    return this.view();
  }
  async reloadConfig() {
    this.config = await this.api.core.loadConfig();
    const encrypted = await this.vault.entries();
    for (const [provider, entries] of Object.entries(encrypted)) {
      if (!Object.hasOwn(this.config.profiles, provider)) continue;
      const authMode = this.config.profiles[provider].authMode;
      for (const [name, value] of Object.entries(entries)) this.api.core.upsertKey(this.config, provider, name, value);
      if (authMode !== undefined) this.config.profiles[provider].authMode = authMode;
    }
  }
  async refreshIndex() {
    this.index = await this.api.sessions.listSessions();
    try { this.tasks = await this.api.daemon.activeTasks(); this.daemonWarning = ''; }
    catch (error) { this.tasks = []; this.daemonWarning = error.message; }
  }
  async remember() {
    this.preferences.project = this.project;
    this.preferences.sessionId = this.session?.id;
    await this.api.core.atomicJson(this.statePath, this.preferences);
  }
  async addProject(path) {
    const directory = await realpath(path);
    if (!(await stat(directory)).isDirectory()) throw new Error('Choose a project folder.');
    await this.detach(); this.session = null; this.project = directory;
    this.preferences.projects = [directory, ...this.preferences.projects.filter(item => item !== directory)].slice(0, 30);
    await this.remember(); await this.refreshIndex(); this.changed(); return this.view();
  }
  view() {
    const provider = this.session?.profile || this.config?.activeProfile;
    const profile = { ...this.config?.profiles[provider], model: this.session?.model || this.config?.profiles[provider]?.model, ...(this.session ? { protocol: this.session.protocol } : {}) };
    const capability = reasoning.reasoningCapabilities(profile, this.reasoningCatalog?.get(provider + '/' + profile.model));
    const providers = Object.entries(this.config?.profiles || {}).map(([name, p]) => ({
      name, label: p.label || name, baseUrl: p.baseUrl, protocol: p.protocol, model: p.model || '',
      enabledModels: p.enabledModels, knownModels: p.knownModels, modelProtocols: p.modelProtocols || {}, activeKey: p.activeKey, maxRetries: p.maxRetries ?? this.api.core.DEFAULT_MAX_RETRIES,
      maxTokens: p.maxTokens, contextWindow: p.contextWindow, requestTimeoutMs: p.requestTimeoutMs,
      keys: this.api.core.savedKeys(this.config, name).map(key => key.name), apiKeyEnv: p.apiKeyEnv || '', authMode: p.authMode || 'key',
    }));
    const publicHistory = this.session?.history;
    const compactions = this.session?.compactions;
    if (this.cachedSession !== this.session || this.cachedHistory !== publicHistory || this.cachedHistoryLength !== publicHistory?.length || this.cachedCompactions !== compactions || this.cachedRun !== this.session?.run || this.cachedStatus !== this.status) {
      this.cachedSession = this.session;
      this.cachedHistory = publicHistory;
      this.cachedHistoryLength = publicHistory?.length;
      this.cachedCompactions = compactions;
      this.cachedRun = this.session?.run;
      this.cachedStatus = this.status;
      this.cachedPublicHistory = publicSession(this.session)?.history;
    }
    const snapshot = publicSession(this.session, this.cachedPublicHistory);
    return {
      version: this.api.core.VERSION + ' Preview', engineVersion: this.api.core.VERSION, project: this.project,
      projects: this.preferences?.projects || [], sessions: this.index || [], tasks: this.tasks || [],
      providers, activeProfile: this.config?.activeProfile, presets: this.api.core.PRESETS, protocols: this.api.core.PROTOCOLS,
      vaultAvailable: this.vault.available(), session: snapshot, status: this.status,
      reasoning: { ...capability, effort: reasoning.reasoningSetting(profile) || 'default', model: profile.model, provider },
      liveText: this.liveText, liveThinking: this.liveThinking, activity: this.activity, tool: this.tool,
      requests: this.requests, context: this.context, account: this.account.state,
      diagnostics: active(this.status) ? this.requestDiagnostics || this.session?.diagnostics : this.session?.diagnostics,
      accountLines: accounts.routerAccountHud(this.account.state, 180), accountDetails: accounts.routerAccountDetails(this.account.state),
      error: this.error || '', daemonWarning: this.daemonWarning || '',
      update: this.update || { status: 'idle', current: this.api.core.VERSION, available: null },
      terminal: this.terminal.state,
      desktopSettings: this.settings(),
      agentSettings: { maxSteps: this.api.core.resolveMaxSteps(this.config) },
    };
  }
  changed() {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.emit('state', this.view()); }, 40);
  }
  async bootstrap() { await this.refreshIndex(); return this.view(); }
  settings() { return desktopSettings(this.preferences?.settings); }
  async saveDesktopSettings({ settings, reset = false }) {
    if (typeof reset !== 'boolean') throw new Error('Invalid settings reset.');
    const next = reset ? desktopSettings() : { ...this.settings(), ...validateDesktopSettings(settings) };
    const preferences = { ...this.preferences, settings: next };
    await this.api.core.atomicJson(this.statePath, preferences);
    this.preferences = preferences;
    this.emit('settings', next);
    this.changed();
    return this.view();
  }
  async saveAgentSettings(args) {
    if (Object.keys(args).some(key => !['provider', 'maxSteps', 'maxRetries', 'maxTokens', 'contextWindow', 'requestTimeoutMs'].includes(key))) throw new Error('Unknown agent setting.');
    const config = await this.api.core.loadConfig();
    const name = args.provider || this.session?.profile || config.activeProfile;
    if (!Object.hasOwn(config.profiles, name)) throw new Error('Provider not found.');
    const profile = { ...config.profiles[name] };
    if (args.maxSteps !== undefined) {
      if (args.maxSteps === null) delete config.maxSteps;
      else config.maxSteps = this.api.core.validateMaxSteps(args.maxSteps);
    }
    for (const key of ['maxRetries', 'maxTokens', 'contextWindow', 'requestTimeoutMs']) {
      if (!Object.hasOwn(args, key)) continue;
      if (args[key] === null) delete profile[key];
      else profile[key] = args[key];
    }
    this.api.core.validateProfile(profile);
    config.profiles[name] = profile;
    await this.api.core.saveConfig(config);
    await this.reloadConfig();
    this.changed();
    return this.view();
  }
  async recap() {
    if (this.recapJob) return this.recapJob;
    if (!this.session) throw new Error('Open a conversation before requesting a recap.');
    const session = structuredClone(this.session);
    const profile = this.profile(session.profile, session.model, session.protocol);
    this.recapJob = recapApi.generateRecap({ session, profile, signal: AbortSignal.timeout(120000) }).then(text => ({ text })).finally(() => { this.recapJob = null; });
    return this.recapJob;
  }
  async useChatWorkspace() {
    await this.detach(); this.session = null; this.project = null;
    await this.remember(); await this.refreshIndex(); this.changed(); return this.view();
  }
  async mcp({ action = 'list', name, server } = {}) {
    if (!['list', 'save', 'remove', 'enable', 'disable'].includes(action)) throw new Error('Invalid MCP action.');
    const config = await mcpApi.loadMcpConfig();
    if (action !== 'list') {
      string(name, 'MCP server name', 40);
      if (action === 'save') {
        mcpApi.validateServer(name, server);
        const existing = config.mcpServers[name];
        const next = { ...structuredClone(server), ...(existing?.env ? { env: existing.env } : {}) };
        mcpApi.validateServer(name, next);
        config.mcpServers = { ...config.mcpServers, [name]: next };
      } else {
        if (!Object.hasOwn(config.mcpServers, name)) throw new Error('MCP server not found.');
        if (action === 'remove') delete config.mcpServers[name];
        else config.mcpServers[name].enabled = action === 'enable';
      }
      await mcpApi.saveMcpConfig(config);
    }
    return { servers: Object.entries(config.mcpServers).map(([name, server]) => ({ name, command: server.command, args: server.args || [], url: server.url, bearerEnv: server.bearerEnv, cwd: server.cwd, enabled: server.enabled !== false, timeoutMs: server.timeoutMs })) };
  }
  profile(name, model, protocol) {
    const p = this.api.core.withCredentials(this.config, name);
    if (model !== undefined) { if (typeof model !== 'string' || model.length > 512) throw new Error('Invalid model.'); p.model = model; }
    p.protocol = this.api.core.modelProtocol(p);
    if (protocol) p.protocol = protocol;
    this.api.core.validateProfile(p); return p;
  }
  async models({ refresh = false } = {}) {
    await this.reloadConfig();
    const catalog = await this.api.models.collectModels(this.config, { refresh: refresh === true, timeoutMs: 10000 });
    this.reasoningCatalog = new Map(catalog.allModels.map(item => [item.provider + '/' + item.id, item]));
    this.changed(); return catalog;
  }
  async newSession({ provider, model } = {}) {
    await this.detach(); await this.reloadConfig();
    const profile = this.profile(provider || this.config.activeProfile, model);
    this.session = this.api.sessions.newSession(profile, this.project || this.chatWorkspace);
    if (!this.project) this.session.chatOnly = true;
    this.session.permission = this.settings().defaultPermission; this.session.taskMode = this.settings().defaultMode; this.session.subagentPermission = 'disabled';
    await this.leases.acquire(this.session.id); await this.api.sessions.saveSession(this.session);
    this.account.setProfile(profile); await this.remember(); await this.refreshIndex(); this.changed(); return this.view();
  }
  async deleteSession({ id }) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid conversation ID.');
    await this.refreshIndex();
    const metadata = this.index.find(item => item.id === id);
    if (!metadata) throw new Error('Conversation not found.');
    if ((this.session?.id === id && active(this.status)) || await this.api.daemon.findActiveTask(id, metadata.cwd)) throw new Error('Stop this conversation before deleting it. Its task is still running.');
    if (!await this.confirm('Delete conversation', 'Permanently delete "' + metadata.title + '" and its saved checkpoints? Project files will be kept.')) return this.view();
    await this.leases.acquire(id);
    try {
      await this.api.sessions.deleteSession(id);
      if (this.session?.id === id) { await this.detach(); this.session = null; await this.remember(); }
    } finally { await this.leases.release(id); }
    await this.refreshIndex(); this.changed(); return this.view();
  }
  async openSession({ id }) {
    string(id, 'conversation ID', 36);
    await this.refreshIndex();
    const metadata = this.index.find(item => item.id === id);
    if (!metadata) throw new Error('Conversation not found.');
    await this.detach(); await this.reloadConfig();
    const running = await this.api.daemon.findActiveTask(id, metadata.cwd);
    if (running) {
      this.session = running.session; this.project = running.session.chatOnly ? null : metadata.cwd; this.adopt(running);
      this.info = running.info; this.subscribe();
    } else {
      const profile = this.profile(metadata.profile, metadata.model, metadata.protocol);
      try { this.session = await this.api.sessions.loadSession(id, profile, metadata.cwd, { leases: this.leases }); }
      catch (error) { await this.leases.release(id); throw error; }
      this.project = this.session.chatOnly ? null : metadata.cwd;
    }
    this.account.setProfile(this.profile(this.session.profile, this.session.model, this.session.protocol));
    await this.remember(); this.changed(); return this.view();
  }
  async skills({ action = 'list', name, source } = {}) {
    if (!['list', 'show', 'use', 'off', 'add'].includes(action)) throw new Error('Use /skills [list|show|use|off|add] [name/path].');
    const library = new skillApi.SkillLibrary({ cwd: this.project || this.chatWorkspace });
    await library.discover();
    let detail;
    if (action === 'add') {
      string(source, 'skill folder', 4096);
      await skillApi.installSkill(source, { cwd: this.project || this.chatWorkspace });
      await library.discover();
    } else if (action !== 'list') {
      string(name, 'skill name', 64);
      detail = await library.inspect(name);
      if (action !== 'show') {
        if (!this.session) await this.newSession();
        if (!active(this.status)) await this.lockIdle();
        const selected = new Set(this.session.skills || []), disabled = new Set(this.session.disabledSkills || []);
        if (action === 'use') { selected.add(name); disabled.delete(name); }
        else { selected.delete(name); disabled.add(name); }
        await this.patch({ skills: [...selected], disabledSkills: [...disabled] });
      }
    }
    return { entries: [...library.entries.values()], errors: library.errors, detail, session: publicSession(this.session) };
  }
  async deleteFailedMessage({ sessionId, index, text }) {
    if (!this.session || this.session.id !== sessionId) throw new Error('This conversation is no longer selected.');
    if (active(this.status)) throw new Error('Stop the current turn before removing a failed message.');
    if (!Number.isInteger(index) || index < 0 || typeof text !== 'string') throw new Error('Invalid message.');
    await this.lockIdle();
    if (!removableFailedMessages(this.session).has(index) || this.session.history[index].text !== text) throw new Error('This message has changed or already has a response. Refresh the conversation.');
    const next = structuredClone(this.session);
    next.history.splice(index, 1);
    next.context = undefined;
    const remaining = removableFailedMessages(next);
    if (!remaining.size) delete next.run;
    await this.api.sessions.saveSession(next);
    this.session = next;
    this.error = remaining.size ? next.run.error || '' : '';
    this.status = remaining.size ? 'error' : 'idle';
    await this.refreshIndex();
    this.changed();
    return this.view();
  }
  async continueTask() {
    if (active(this.status)) throw new Error('This task is already running. Send a message to steer it, or stop it first.');
    if (!this.session?.history.length) throw new Error('No conversation to continue.');
    return this.startTurn({});
  }
  async configure({ key, value }) {
    if (key !== 'maxRetries') throw new Error('Use /config set maxRetries <0-20|default>.');
    const parsed = value === 'default' ? undefined : this.api.core.validateMaxRetries(value);
    await this.reloadConfig();
    const name = this.session?.profile || this.config.activeProfile;
    if (parsed === undefined) delete this.config.profiles[name].maxRetries;
    else this.config.profiles[name].maxRetries = parsed;
    await this.api.core.saveConfig(this.config); this.changed(); return this.view();
  }
  workspace() {
    if (!this.project) throw new Error('Open a project first.');
    return new Workspace(this.project);
  }
  async workspaceFiles({ path = '.' } = {}) { return { entries: await this.workspace().list(string(path, 'directory', 4096)), path }; }
  async previewFile({ path }) { return this.workspace().preview(string(path, 'file path', 4096)); }
  async gitReview() { return { ...await this.workspace().review(), checkpoints: this.session?.checkpoints || [] }; }
  async restoreCheckpoint({ id }) {
    if (!this.session || active(this.status)) throw new Error('Finish or stop the current turn before restoring a checkpoint.');
    string(id, 'checkpoint ID', 36);
    await this.lockIdle();
    const store = new checkpoints.CheckpointStore({ session: this.session, cwd: this.session.cwd, persist: value => this.api.sessions.saveSession(value) });
    const workspace = new tools.WorkspaceTools({ cwd: this.session.cwd, mode: 'ask', approve: (_kind, summary) => this.confirm('Restore checkpoint', summary) });
    const result = await store.undo(workspace, id);
    this.session.history.push({ role: 'user', text: result, source: 'harness' });
    await this.api.sessions.saveSession(this.session);
    this.changed();
    return this.view();
  }
  async terminalOpen() { this.terminal.open(this.workspace().cwd); return this.view(); }
  async terminalInput({ id, text }) { this.terminal.input(id, text); return this.view(); }
  async terminalStop() { await this.terminal.stop(); this.changed(); return this.view(); }
  async send({ text, timing = 'steer', attachments = [] }) {
    string(text, 'message');
    if (!Array.isArray(attachments) || attachments.length > 20) throw new Error('Attach at most 20 files.');
    if (attachments.length) {
      const references = [];
      for (const path of new Set(attachments)) references.push(await this.workspace().attachment(string(path, 'attachment', 4096)));
      text += '\n\nAttached workspace file references (read these exact paths when relevant; contents are not embedded):\n' + references.map(file => JSON.stringify(file)).join('\n');
      string(text, 'message');
    }
    return this.startTurn({ text, timing });
  }
  async compact() {
    if (active(this.status)) throw new Error('Finish or stop the current turn before compacting.');
    if (!this.session?.history.length) throw new Error('No conversation to compact yet.');
    return this.startTurn({ compactOnly: true });
  }
  async startTurn({ text, timing = 'steer', compactOnly = false }) {
    if (!['steer', 'after'].includes(timing)) throw new Error('Invalid queue timing.');
    if (!this.session) await this.newSession();
    this.error = '';
    if (active(this.status)) {
      const queue = this.session.pendingMessages || [];
      if (queue.length >= 100) throw new Error('Message queue is full.');
      const result = await this.control('patch', { fields: { pendingMessages: [...queue, { id: randomUUID(), text, timing }] } });
      this.adopt(result); this.changed(); return this.view();
    }
    await this.reloadConfig();
    await this.lockIdle();
    const profile = this.profile(this.session.profile, this.session.model, this.session.protocol);
    if (this.api.core.needsSetup(profile)) throw new Error('Configure a provider, model, and API key in Settings first.');
    const info = await this.api.daemon.ensureDaemon();
    await this.leases.acquire(this.session.id);
    await this.api.sessions.saveSession(this.session); await this.leases.release(this.session.id);
    try {
      const state = await (await this.api.daemon.daemonRequest(info, '/start', {
        profile, credentials: this.api.core.runtimeCredentials(profile), session: this.session, cwd: this.session.cwd,
        prompt: text, mode: this.session.permission || 'ask', maxSteps: this.api.core.resolveMaxSteps(this.config),
        compactOnly,
      })).json();
      this.seq = 0; this.info = info; this.adopt(state); this.account.setProfile(profile); this.subscribe();
    } catch (error) {
      const running = await this.api.daemon.findActiveTask(this.session.id, this.session.cwd).catch(() => null);
      if (running) { this.seq = 0; this.info = running.info; this.adopt(running); this.subscribe(); }
      else { await this.leases.acquire(this.session.id); throw error; }
    }
    await this.refreshIndex(); this.changed(); return this.view();
  }
  adopt(state) {
    if (this.session?.id === state.session.id && state.seq < (this.seq || 0)) return;
    this.session = state.session; this.seq = state.seq || 0; this.status = state.status || 'idle';
    this.liveText = state.liveText || ''; this.liveThinking = state.liveThinking || '';
    this.activity = state.liveActivity || ''; this.requests = state.requests || []; this.tool = null;
  }
  async control(action, fields = {}) {
    if (!this.info || !this.session) throw new Error('There is no active task.');
    return (await this.api.daemon.daemonRequest(this.info, '/task/' + this.session.id + '/control', { action, ...fields })).json();
  }
  async patch(fields) {
    if (!this.session) throw new Error('Start a conversation first.');
    if (active(this.status)) this.adopt(await this.control('patch', { fields }));
    else {
      await this.lockIdle(); Object.assign(this.session, fields); await this.api.sessions.saveSession(this.session);
    }
    this.changed(); return this.view();
  }
  async cancel() { this.adopt(await this.control('cancel')); this.changed(); return this.view(); }
  async clearQueue() { return this.patch({ pendingMessages: [] }); }
  async reply({ id, value }) {
    const request = this.requests.find(item => item.id === id);
    if (!request) throw new Error('This question is no longer pending.');
    if (request.kind === 'approve' ? typeof value !== 'boolean' : value !== null && (typeof value !== 'string' || value.length > 20000)) throw new Error('Invalid answer.');
    this.adopt(await this.control('reply', { id, value })); this.changed(); return this.view();
  }
  async setMode({ mode }) {
    if (!['plan', 'edit'].includes(mode)) throw new Error('Invalid task mode.');
    return this.patch({ taskMode: mode });
  }
  async setPermission({ permission }) {
    if (!permissions.includes(permission)) throw new Error('Invalid permission.');
    if (permission === 'full-access' && !await this.confirm('Full access', 'Allow commands and file changes without approval in this conversation? Commands can affect files outside the project.')) return this.view();
    return this.patch({ permission });
  }
  async setSubagents({ permission }) {
    if (!['disabled', 'read-only', 'auto-edit'].includes(permission)) throw new Error('Invalid subagent permission.');
    if (permission !== 'disabled' && !await this.confirm('Enable subagents', 'Allow the agent to delegate tasks to subagents with ' + permission + ' permissions in this conversation?')) return this.view();
    return this.patch({ subagentPermission: permission });
  }
  async switchModel({ provider, model }) {
    string(model, 'model', 512);
    if (active(this.status)) throw new Error('Switch models after the current turn finishes. Your history will be kept.');
    if (!this.session) return this.newSession({ provider, model });
    await this.reloadConfig(); const profile = this.profile(provider, model);
    await this.lockIdle();
    this.session = this.api.sessions.switchSessionProfile(this.session, profile);
    await this.api.sessions.saveSession(this.session); this.account.setProfile(profile);
    await this.refreshIndex(); this.changed(); return this.view();
  }
  async setProtocol({ protocol }) {
    if (active(this.status)) throw new Error('Change API protocol after the current turn finishes.');
    await this.reloadConfig();
    const name = this.session?.profile || this.config.activeProfile;
    const model = this.session?.model || this.config.profiles[name].model;
    const next = this.api.core.setModelProtocol(this.config.profiles[name], model, protocol);
    if (this.session) await this.lockIdle();
    const updated = { ...this.config, profiles: { ...this.config.profiles, [name]: next } };
    await this.api.core.saveConfig(updated);
    this.config.profiles[name] = next;
    const profile = this.profile(name, model);
    if (this.session) {
      this.session = this.api.sessions.switchSessionProfile(this.session, profile);
      await this.api.sessions.saveSession(this.session);
      await this.refreshIndex();
    }
    this.account.setProfile(profile);
    this.changed();
    return this.view();
  }
  async setReasoning({ effort }) {
    if (active(this.status)) throw new Error('Change reasoning after the current turn finishes.');
    await this.reloadConfig();
    const name = this.session?.profile || this.config.activeProfile;
    const profile = this.profile(name, this.session?.model, this.session?.protocol);
    if (!profile.model) throw new Error('Select a model first.');
    const metadata = this.reasoningCatalog?.get(name + '/' + profile.model);
    const capabilities = reasoning.reasoningCapabilities(profile, metadata);
    if (!['default', ...capabilities.levels].includes(effort)) throw new Error('Unsupported reasoning level for ' + profile.model + '.');
    const saved = this.config.profiles[name];
    saved.modelReasoning = { ...saved.modelReasoning, [profile.model]: { ...saved.modelReasoning?.[profile.model], ...(metadata?.reasoningCapabilities ? { discovered: metadata.reasoningCapabilities } : {}), effort } };
    await this.api.core.saveConfig(this.config);
    this.changed(); return this.view();
  }
  async deleteProvider({ name }) {
    string(name, 'provider name', 48);
    await this.reloadConfig();
    if (!Object.hasOwn(this.config.profiles, name)) throw new Error('Provider not found.');
    const tasks = await this.api.daemon.activeTasks();
    if ((this.session?.profile === name && active(this.status)) || tasks.some(task => (task.profile || task.session?.profile) === name)) throw new Error('Stop tasks using this provider before deleting it.');
    if (!await this.confirm('Delete provider', 'Remove "' + (this.config.profiles[name].label || name) + '" and its saved API keys? Conversations and project files will be kept.')) return this.view();
    await this.vault.removeProvider(name);
    delete this.config.profiles[name];
    delete this.api.core.credentialStore(this.config).profiles[name];
    if (this.config.activeProfile === name) this.config.activeProfile = Object.keys(this.config.profiles)[0] || null;
    await this.api.core.saveCredentials(this.config);
    await this.api.core.saveConfig(this.config);
    this.reasoningCatalog = null;
    if (this.session?.profile === name) {
      this.account.setProfile({ routerAccount: false });
      this.error = 'This provider was removed. Choose another model to continue with your saved history.';
    }
    this.changed();
    return this.view();
  }
  async saveProvider(args) {
    const name = string(args.name, 'provider name', 48); this.api.core.validateKeyName(name);
    if (['__proto__', 'constructor', 'prototype'].includes(name)) throw new Error('Reserved provider name.');
    await this.reloadConfig();
    const previous = this.config.profiles[name] || {};
    const p = { ...previous, label: string(args.label || name, 'label', 100), baseUrl: string(args.baseUrl, 'API URL', 2048), protocol: args.protocol, model: string(args.model, 'model', 512) };
    if (args.authMode !== undefined) { if (!['key', 'none'].includes(args.authMode)) throw new Error('Invalid authentication mode.'); p.authMode = args.authMode; }
    if (args.apiKeyEnv) p.apiKeyEnv = string(args.apiKeyEnv, 'environment variable', 100);
    if (args.enabledModels !== undefined) p.enabledModels = args.enabledModels;
    else if (Object.hasOwn(args, 'enabledModels')) delete p.enabledModels;
    if (args.knownModels !== undefined) p.knownModels = args.knownModels;
    if (args.activeKey) { this.api.core.validateKeyName(args.activeKey); p.activeKey = args.activeKey; }
    this.api.core.validateProfile(p);
    this.config.profiles[name] = p;
    if (args.apiKey) {
      const keyName = args.keyName || 'default'; this.api.core.upsertKey(this.config, name, keyName, args.apiKey);
      await this.vault.save(name, keyName, args.apiKey); p.activeKey = keyName;
    }
    if (args.makeDefault === true || !this.config.activeProfile) this.config.activeProfile = name;
    await this.api.core.saveConfig(this.config); await this.reloadConfig();
    if (this.session?.profile === name && !active(this.status)) this.account.setProfile(this.profile(name, this.session.model, this.session.protocol));
    this.changed(); return this.view();
  }
  async refreshAccount() { await this.account.refresh({ force: true }); return this.view(); }
  subscribe() {
    this.connection?.abort(); const controller = this.connection = new AbortController();
    const id = this.session.id, info = this.info;
    this.streamJob = this.stream(controller, id, info).catch(error => { if (!controller.signal.aborted) { this.status = 'disconnected'; this.error = error.message; this.changed(); } });
  }
  async stream(controller, id, info) {
    let failures = 0;
    while (!controller.signal.aborted) {
      try {
        const response = await this.api.daemon.daemonRequest(info, '/task/' + id + '/events?after=' + this.seq, undefined, { signal: controller.signal });
        const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '', doneEvent = false;
        try {
          while (!controller.signal.aborted) {
            const { value, done } = await reader.read(); if (done) break;
            buffer += decoder.decode(value, { stream: true }); let end;
            while ((end = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
              if (!line) continue;
              const event = JSON.parse(line);
              if (controller.signal.aborted) return;
              doneEvent = this.event(event) || doneEvent;
            }
          }
        } finally { await reader.cancel().catch(() => {}); }
        if (controller.signal.aborted || doneEvent) return;
        throw new Error('Daemon stream disconnected.');
      } catch (error) {
        if (controller.signal.aborted) return;
        this.status = 'reconnecting'; this.activity = 'Reconnecting to daemon. Your task continues in the background.'; this.changed();
        if (++failures > 30) throw new Error('Unable to reconnect. Reopen this conversation to attach again. No task was replayed.');
        await new Promise(resolve => setTimeout(resolve, 500));
        if (controller.signal.aborted) return;
        const current = await this.api.daemon.discoverDaemon();
        if (!current || current.token !== info.token) throw new Error('The daemon stopped or restarted. Reopen the saved conversation to recover. No task was replayed.');
        const snapshot = await (await this.api.daemon.daemonRequest(info, '/task/' + id)).json();
        if (controller.signal.aborted) return;
        this.adopt(snapshot); this.changed();
        if (!active(this.status)) return;
      }
    }
  }
  event(event) {
    if (event.seq && event.seq <= (this.seq || 0)) return false;
    if (event.seq) this.seq = Math.max(this.seq || 0, event.seq);
    const args = event.args || [], item = args[0];
    if (event.name === 'state') { this.session = item; if (!item.streamDraft && item.history.at(-1)?.role === 'assistant') { this.liveText = ''; this.liveThinking = ''; } }
    else if (event.name === 'resync') { this.session = item; this.liveText = args[1]; this.liveThinking = args[2]; this.activity = args[3]; }
    else if (event.name === 'onText') { this.liveText += item; this.liveThinking = ''; }
    else if (event.name === 'onThinking' && !this.liveText) this.liveThinking = (this.liveThinking + item).slice(-12000);
    else if (event.name === 'onActivity') { this.activity = item; this.status = item === 'Waiting for your answer' || this.requests.some(request => request.blocking !== false) ? 'waiting' : 'running'; }
    else if (event.name === 'onDiagnostics') {
      if (item.request) this.requestDiagnostics = item.request;
      if (item.response) this.requestDiagnostics = { ...this.requestDiagnostics, response: item.response };
      if (item.responseShape) this.requestDiagnostics = { ...this.requestDiagnostics, responseShape: item.responseShape };
      if (item.requestFinished) this.requestDiagnostics = { ...this.requestDiagnostics, ...item.requestFinished, error: undefined };
      if (item.requestError) this.requestDiagnostics = { ...this.requestDiagnostics, error: item.requestError };
      if (item.requestId) this.requestDiagnostics = { ...this.requestDiagnostics, requestId: item.requestId };
      if (item.retry) {
        if (item.resetOutput) { this.liveText = ''; this.liveThinking = ''; }
        this.activity = 'Retry ' + item.retry.attempt + '/' + item.retry.maxRetries + (item.retry.status ? ' after HTTP ' + item.retry.status : '') + ' in ' + (item.retry.delayMs / 1000).toFixed(1) + 's';
      }
    }
    else if (event.name === 'onTool') this.tool = { name: item.name, arguments: item.arguments };
    else if (event.name === 'onResult') this.tool = null;
    else if (event.name === 'onContext') this.context = item;
    else if (event.name === 'onCompact') {
      this.activity = item.state === 'started' ? 'Compacting conversation context' : 'Conversation context compacted';
      if (item.after) this.context = item.after;
    }
    else if (event.name === 'onBackground' && this.session) this.session = { ...this.session, backgroundTasks: item };
    else if (event.name === 'onStep') { this.liveText = ''; this.liveThinking = ''; this.activity = 'Waiting for provider'; }
    else if (event.name === 'request') {
      const fresh = !this.requests.some(request => request.id === item.id);
      this.requests = [...this.requests.filter(request => request.id !== item.id), item];
      if (item.blocking !== false) this.status = 'waiting';
      if (fresh) this.emit('notification', { kind: 'attention', title: item.kind === 'question' ? 'Rodas has a question' : 'Rodas needs approval', body: 'Open Rodas Desktop to respond.' });
    }
    else if (event.name === 'request-resolved') { this.requests = this.requests.filter(request => request.id !== item.id); this.status = item.status; }
    else if (event.name === 'done') {
      this.session = item.session; this.status = item.error ? 'error' : 'complete'; this.error = item.error || '';
      this.liveText = ''; this.liveThinking = ''; this.tool = null; this.requests = [];
      this.emit('notification', { kind: item.error ? 'attention' : 'completion', title: item.error ? 'Rodas task needs attention' : 'Rodas finished', body: 'Open Rodas Desktop to review the result.' });
      const id = this.session.id;
      this.enqueue(async () => { if (!this.closed && this.session?.id === id && !active(this.status)) { await this.lockIdle(); this.changed(); } }).catch(error => { this.error = error.message; this.changed(); });
      this.refreshIndex().then(() => this.changed()).catch(error => { this.error = error.message; this.changed(); });
      this.changed(); return true;
    }
    this.changed(); return false;
  }
  async detach() {
    this.connection?.abort(); this.connection = null;
    await this.streamJob; this.streamJob = null;
    await this.leases.close(); this.status = 'idle'; this.info = null; this.seq = 0;
    this.liveText = ''; this.liveThinking = ''; this.activity = ''; this.tool = null; this.requests = []; this.context = null; this.error = '';
  }
  async lockIdle() {
    if (!this.session || active(this.status)) return;
    const profile = this.profile(this.session.profile, this.session.model, this.session.protocol);
    this.session = await this.api.sessions.loadSession(this.session.id, profile, this.session.cwd, { leases: this.leases });
  }
  async close() { this.closed = true; await this.terminal.stop(); clearTimeout(this.timer); this.account.close(); await this.serial.catch(() => {}); await this.detach(); }
}
