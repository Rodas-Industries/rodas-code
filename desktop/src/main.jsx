import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Markdown from 'react-markdown';
import { ArrowDown, ArrowUp, Brain, Check, ChevronDown, ChevronRight, CircleHelp, Clock3, Code2, Copy, Download, FileCode2, Folder, FolderOpen, GitBranch, KeyRound, LoaderCircle, MessageSquare, PanelRightClose, PanelRightOpen, Plus, Search, Settings2, ShieldCheck, Sparkles, Square, Terminal, Trash2, Users, X } from 'lucide-react';
import { ModelPicker, ReasoningPicker, ProtocolPicker, reasoningTitle } from './pickers.jsx';
import { groupTranscript, toolBatches } from './transcript.mjs';
import { useConversationScroll } from './use-conversation-scroll.jsx';
import { commands, parseCommand } from './commands.mjs';
import { McpSettings } from './mcp-settings.jsx';
import { WorkspacePanel, TerminalPanel } from './workspace-panel.jsx';
import { DesktopPreferences, AgentPreferences } from './desktop-settings.jsx';
import { DESKTOP_DEFAULTS } from '../electron/preferences.mjs';
import { ReleaseDetails } from './release-details.jsx';
import './styles.css';

const api = window.rodas;
const basename = path => path?.replaceAll(String.fromCharCode(92), '/').split('/').filter(Boolean).at(-1) || 'Chat without a project';
const running = status => ['running', 'waiting', 'reconnecting'].includes(status);
const compact = value => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value || 0);
const elapsed = seconds => seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's';
function IconButton({ title, children, ...props }) { return <button className="icon-button" title={title} aria-label={title} {...props}>{children}</button>; }
function ReplyHeading({ model, provider, protocol, live = false }) {
  return <div className="message-kicker">RODAS {model && <span className="reply-model" title={'Requested model: ' + model + (provider ? '\nProvider: ' + provider : '') + (protocol ? '\nProtocol: ' + protocol : '')}>{model}{provider && <span className="reply-provider"> · {provider}</span>}</span>}{live && <span className="live-label">LIVE</span>}</div>;
}
function Modal({ title, subtitle, children, close, wide = false }) {
  const ref = useRef();
  useEffect(() => {
    const previous = document.activeElement; const node = ref.current;
    node.querySelector('input,button,select,textarea')?.focus();
    function keys(event) {
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
      if (event.key !== 'Tab') return;
      const focusable = [...node.querySelectorAll('button:not(:disabled),input,select,textarea,[tabindex="0"]')];
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    node.addEventListener('keydown', keys);
    return () => { node.removeEventListener('keydown', keys); previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <section className={'modal ' + (wide ? 'wide' : '')} ref={ref} role="dialog" aria-modal="true" aria-label={title}>
      <header><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><IconButton title="Close" onClick={close}><X size={18}/></IconButton></header>
      {children}
    </section>
  </div>;
}
function Message({ turn, grouped = false, onDelete }) {
  const [copied, setCopied] = useState(false);
  if (turn.interruptedResponse) return <details className="tool-card interrupted-response"><summary><MessageSquare size={14}/><span>Interrupted response saved</span>{turn.interruptedResponse.attempt && <small>Attempt {turn.interruptedResponse.attempt}</small>}<ChevronDown size={14}/></summary><div className="interrupted-body"><div className="markdown"><Markdown>{turn.interruptedResponse.text || '(No response text)'}</Markdown></div>{turn.interruptedResponse.thinking && <Thinking text={turn.interruptedResponse.thinking}/>}<p className="field-hint">{turn.interruptedResponse.reason}</p><p className="field-hint">Saved for reference. Draft tool calls were not executed.</p></div></details>;
  if (turn.source === 'harness' && turn.backgroundReports?.length) return <details className="tool-group"><summary><Terminal size={14}/><span>{turn.backgroundReports.length} background {turn.backgroundReports.length === 1 ? 'result' : 'results'}</span><ChevronDown size={14}/></summary><div>{turn.backgroundReports.map(task => <Message key={task.id} grouped turn={{ role: 'tool', name: task.tool, text: task.result?.text || task.status, isError: task.result?.isError }}/>)}</div></details>;
  if (turn.role === 'tool') return <details className={'tool-card ' + (turn.isError ? 'failed' : '')}>
    <summary><Terminal size={14}/><span>{turn.name || 'Tool result'}</span>{turn.change && <span className="diff-count"><b>+{turn.change.added}</b><i>-{turn.change.removed}</i></span>}<span className="tool-status">{turn.isError ? 'Failed' : 'Complete'}</span><ChevronDown size={14}/></summary>
    {turn.change && <div className="diff"><div className="diff-path"><FileCode2 size={14}/>{turn.change.path}</div><pre>{turn.change.diff?.split('\n').map((line, i) => <span key={i} className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''}>{line}{'\n'}</span>)}</pre></div>}
    <pre className="tool-output">{turn.text}</pre>
  </details>;
  if (!turn.text) return null;
  if (turn.source === 'harness') return <div className="harness-notice">{turn.text}</div>;
  if (turn.role === 'user') return <article className="user-message"><div className="message-kicker">YOU</div><div className="user-text">{turn.text}</div>{onDelete && <button className="failed-message-delete" onClick={onDelete}><Trash2 size={12}/> Remove failed message</button>}</article>;
  return <article className={grouped ? 'response-step' : 'assistant-message'}>{!grouped && <div className="assistant-mark">◇</div>}<div className="assistant-content">{!grouped && <ReplyHeading model={turn.model} provider={turn.provider} protocol={turn.protocol}/>}<div className="markdown"><Markdown components={{ a: ({ children }) => <span className="text-link">{children}</span>, img: ({ alt }) => <span>[Image: {alt}]</span> }}>{turn.text}</Markdown></div>
    <button className="copy-button" onClick={async () => { await navigator.clipboard.writeText(turn.text); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? <Check size={12}/> : <Copy size={12}/>} {copied ? 'Copied' : 'Copy'}</button>
  </div></article>;
}
function ResponseGroup({ turns = [], session, live, children }) {
  const attributed = turns.find(turn => turn.role === 'assistant' && turn.model);
  const identity = attributed || (live ? { model: session?.model, provider: session?.profile, protocol: session?.protocol } : {});
  const batches = toolBatches(turns);
  const thoughts = turns.filter(turn => turn.role === 'assistant' && turn.thinking).map(turn => turn.thinking).join('\n\n');
  const firstTool = turns.findIndex(turn => turn.role === 'tool');
  if (!live && !turns.some(turn => turn.text || turn.change || turn.thinking)) return null;
  return <section className="assistant-message response-group"><div className="assistant-mark">◇</div><div className="assistant-content"><ReplyHeading {...identity} live={live}/>{thoughts && <Thinking text={thoughts}/>} {turns.map((turn, index) => turn.role === 'tool' ? (index === firstTool && <ToolGroups key="tools" batches={batches}/>) : <React.Fragment key={index}>{turn.role === 'assistant' && turn.model && (turn.model !== identity.model || turn.provider !== identity.provider) && <ReplyHeading model={turn.model} provider={turn.provider} protocol={turn.protocol}/>}<Message turn={turn} grouped/></React.Fragment>)}{children}</div></section>;
}
function Thinking({ text, live = false }) {
  return <details className="thinking" open={live || undefined}><summary><Sparkles size={14}/> Thinking {live && <LoaderCircle size={13} className="spin"/>}</summary><div><Markdown components={{ a: ({ children }) => <span className="text-link">{children}</span>, img: () => null }}>{text}</Markdown></div></details>;
}
function ToolGroups({ batches }) {
  const calls = batches.flatMap(batch => batch.turns);
  const failures = calls.filter(turn => turn.isError).length;
  return <details className="tool-group"><summary><Terminal size={14}/><span>{calls.length} tool {calls.length === 1 ? 'call' : 'calls'}</span>{failures > 0 && <span className="tool-status">{failures} failed</span>}<ChevronDown size={14}/></summary><div>{batches.map((batch, index) => batch.turns.length > 1 ? <details className="tool-batch" key={batch.key}><summary><Terminal size={13}/><span>Batch {index + 1}</span><span className="tool-status">{batch.turns.length} calls</span><ChevronDown size={14}/></summary><div>{batch.turns.map((turn, i) => <Message key={turn.callId || i} turn={turn} grouped/>)}</div></details> : <Message key={batch.key} turn={batch.turns[0]} grouped/>)}</div></details>;
}
function ProviderSettings({ state, call, close, openMcp }) {
  const [section, setSection] = useState('providers');
  const [selected, setSelected] = useState(state.session?.profile || state.activeProfile), [form, setForm] = useState({}), [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [discovery, setDiscovery] = useState(null);
  useEffect(() => {
    const p = state.providers.find(item => item.name === selected);
    setForm(p ? { ...p, keyName: '', apiKey: '', makeDefault: state.activeProfile === p.name } : { name: '', label: '', ...state.presets.rodas, model: '', keyName: 'default', apiKey: '', makeDefault: false, authMode: 'key' });
    setNotice(''); setDiscovery(null);
  }, [selected]);
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));
  async function save(event) {
    event.preventDefault(); setBusy(true); setNotice('');
    const result = await call('saveProvider', form);
    if (result) { setNotice('Provider saved. Select its model from the model picker to use it.'); setForm(current => ({ ...current, apiKey: '' })); }
    setBusy(false);
  }
  async function discover() {
    setBusy(true);
    try { const result = await api.invoke('models', { refresh: true }); setDiscovery(result); }
    catch (error) { setNotice(error.message); }
    setBusy(false);
  }
  async function remove() {
    setBusy(true);
    const result = await call('deleteProvider', { name: selected });
    if (result && !result.providers.some(item => item.name === selected)) setSelected(result.activeProfile || '');
    setBusy(false);
  }
  const known = form.knownModels || form.enabledModels || [];
  const providerModels = discovery?.allModels.filter(item => item.provider === selected) || [];
  const unseen = providerModels.filter(item => !known.includes(item.id));
  return <Modal title="Settings" subtitle="Make Rodas work the way you do." close={close} wide>
    <nav className="settings-tabs" aria-label="Settings sections">{[['providers', 'Providers'], ['appearance', 'Appearance'], ['chat', 'Chat & startup'], ['agent', 'Agent'], ['updates', 'Updates']].map(([id, label]) => <button key={id} aria-current={section === id ? 'page' : undefined} className={section === id ? 'selected' : ''} onClick={() => setSection(id)}>{label}</button>)}<button onClick={openMcp}>MCP</button></nav>
    {section === 'providers' ? <div className="settings-layout"><nav className="settings-nav"><div className="section-label">PROVIDERS</div>{state.providers.map(p => <button key={p.name} className={selected === p.name ? 'selected' : ''} onClick={() => setSelected(p.name)}><span className="provider-dot"/>{p.label}</button>)}<button onClick={() => setSelected('')}><Plus size={14}/> Add provider</button><div className="settings-note"><ShieldCheck size={16}/><p>New desktop keys use your OS key store. Existing CLI keys remain usable.</p></div></nav>
      <form className="provider-form" onSubmit={save}>
        <div className="form-title"><KeyRound size={19}/><h3>{selected ? form.label : 'Add a provider'}</h3><span className="tag">Native API</span></div>
        {!selected && <label>Start from<select value="" onChange={event => { const preset = state.presets[event.target.value]; if (preset) setForm(current => ({ ...current, ...preset, name: event.target.value })); }}><option value="" disabled>Choose a preset</option>{Object.entries(state.presets).map(([id,p]) => <option key={id} value={id}>{p.label}</option>)}</select></label>}
        <div className="form-row"><label>Provider ID<input required disabled={!!selected} value={form.name || ''} placeholder="my-provider" pattern="[a-zA-Z0-9_-]{1,48}" onChange={e => set('name', e.target.value)}/></label><label>Display name<input value={form.label || ''} onChange={e => set('label', e.target.value)}/></label></div>
        <label>API base URL<input required type="url" value={form.baseUrl || ''} onChange={e => set('baseUrl', e.target.value)} placeholder="https://rodasrouter.xyz/v1"/></label>
        <div className="form-row"><label>API protocol<select value={form.protocol || 'responses'} onChange={e => set('protocol', e.target.value)}>{state.protocols.map(id => <option key={id}>{id}</option>)}</select></label><label>Default model<input required value={form.model || ''} placeholder="Model ID" onChange={e => set('model', e.target.value)}/></label></div>
        <div className="form-divider"/>
        <div className="form-row"><label>Authentication<select value={form.authMode || 'key'} onChange={e => set('authMode', e.target.value)}><option value="key">API key</option><option value="none">No key (local endpoint)</option></select></label><label>Environment variable<input value={form.apiKeyEnv || ''} placeholder="ROUTER_API_KEY" onChange={e => set('apiKeyEnv', e.target.value)}/></label></div>
        {!!form.keys?.length && <label>Active saved key<select value={form.activeKey || form.keys[0]} onChange={e => set('activeKey', e.target.value)}>{form.keys.map(key => <option key={key}>{key}</option>)}</select></label>}
        <div className="form-row"><label>New key name<input disabled={!state.vaultAvailable} value={form.keyName || ''} placeholder="personal" onChange={e => set('keyName', e.target.value)}/></label><label>New API key<input disabled={!state.vaultAvailable} type="password" autoComplete="off" value={form.apiKey || ''} placeholder={state.vaultAvailable ? 'Stored with OS encryption' : 'OS key store unavailable'} onChange={e => set('apiKey', e.target.value)}/></label></div>
        <p className="field-hint">Leave the key blank to keep existing keys. Add another name to store multiple keys. Desktop keys stay in the desktop vault; CLI keys stay in the CLI store.</p>
        <label className="checkbox-label"><input type="checkbox" checked={!!form.makeDefault} onChange={e => set('makeDefault', e.target.checked)}/> Use as the default provider for new conversations</label>
        {selected && <details className="model-visibility"><summary>Model visibility <span>Choose which models appear</span></summary><button className="secondary-button" type="button" disabled={busy} onClick={discover}>Discover models</button>
          {!!unseen.length && <p className="field-hint">{unseen.length} new models found. Check the models you want to add, then save.</p>}
          {!!providerModels.length && <><label className="checkbox-label"><input type="checkbox" checked={!Array.isArray(form.enabledModels)} onChange={e => set('enabledModels', e.target.checked ? undefined : [form.model])}/> Show all models, including new ones</label><div className="visibility-list">{providerModels.map(item => <label className="checkbox-label" key={item.id}><input type="checkbox" checked={!Array.isArray(form.enabledModels) || form.enabledModels.includes(item.id)} onChange={e => { setForm(current => ({ ...current, knownModels: providerModels.map(m => m.id), enabledModels: e.target.checked ? [...new Set([...(current.enabledModels || providerModels.map(m => m.id)), item.id])] : (current.enabledModels || providerModels.map(m => m.id)).filter(id => id !== item.id) })); }}/>{item.id}{!known.includes(item.id) && <span className="tag">New</span>}</label>)}</div></>}
          {discovery?.errors.filter(item => item.provider === selected).map(item => <p className="inline-error" key={item.provider}>{item.message}</p>)}
        </details>}
        {notice && <p role="status" className="save-notice">{notice}</p>}
        <div className="form-actions"><span><ShieldCheck size={13}/> Keys never reach the conversation.</span>{selected && <button type="button" className="secondary-button" disabled={busy} onClick={remove}>Delete provider</button>}<button className="primary-button" disabled={busy}>{busy ? 'Saving...' : 'Save provider'}</button></div>
      </form>
    </div> : section === 'agent' ? <AgentPreferences state={state} call={call}/> : <DesktopPreferences key={section} section={section} state={state} call={call}/>}
  </Modal>;
}
function Permissions({ state, call, close }) {
  const session = state.session;
  return <Modal title="Conversation permissions" subtitle="Saved with this conversation. Changes also apply while a task is running." close={close}>
    <div className="permission-options">{[
      ['ask', 'Ask before acting', 'Confirm file changes and commands.'], ['read-only', 'Read only', 'Inspect files and reason without changing your project.'],
      ['auto-edit', 'Allow file edits', 'File changes are allowed. Commands still need approval.'], ['full-access', 'Full access', 'Allow commands and file changes. Requires confirmation.'],
    ].map(([id,title,description]) => <button key={id} disabled={!session} className={session?.permission === id ? 'selected' : ''} onClick={() => call('setPermission', { permission: id })}><ShieldCheck size={18}/><span><strong>{title}</strong><small>{description}</small></span>{session?.permission === id && <Check size={17}/>}</button>)}</div>
    <div className="permission-subagents"><h3><Users size={16}/> Subagents</h3><p>Delegation is disabled until you explicitly enable it.</p><select aria-label="Subagent permissions" disabled={!session} value={session?.subagentPermission || 'disabled'} onChange={e => call('setSubagents', { permission: e.target.value })}><option value="disabled">Disabled</option><option value="read-only">Allow read-only subagents</option><option value="auto-edit">Allow subagents to edit files</option></select></div>
    {!session && <p className="field-hint padded">Start a conversation to set its permissions.</p>}
  </Modal>;
}
function Skills({ state, call, close }) {
  const [catalog, setCatalog] = useState(null), [query, setQuery] = useState(''), [detail, setDetail] = useState(null), [pending, setPending] = useState(false), [source, setSource] = useState('');
  useEffect(() => { let mounted = true; call('skills').then(result => { if (mounted) setCatalog(result); }); return () => { mounted = false; }; }, [state.project]);
  async function change(action, name) {
    setPending(true);
    const result = await call('skills', { action, name, ...(action === 'add' ? { source } : {}) });
    if (result) { setCatalog(result); if (action === 'show') setDetail(result.detail); if (action === 'add') setSource(''); }
    setPending(false);
  }
  const entries = catalog?.entries.filter(item => (item.name + ' ' + item.description + ' ' + item.source).toLowerCase().includes(query.toLowerCase())) || [];
  return <Modal title="Skills" subtitle="Activate workflows for this conversation. Your permission settings still apply." close={close} wide>
    <div className="skills-toolbar"><input aria-label="Search skills" placeholder="Search skills" value={query} onChange={event => setQuery(event.target.value)}/><span>{catalog?.entries.length ?? '…'} available</span></div>
    <div className="skills-list">{entries.map(item => { const enabled = state.session?.skills?.includes(item.name); return <article className="skill-row" key={item.name}><div><strong>{'$' + item.name}</strong><span className="tag">{item.source}</span>{enabled && <span className="skill-active">Active</span>}<p>{item.description}</p></div><div className="skill-actions"><button className="secondary-button" disabled={pending} onClick={() => change('show', item.name)}>View</button><button className={enabled ? 'secondary-button' : 'primary-button'} disabled={pending} onClick={() => change(enabled ? 'off' : 'use', item.name)}>{enabled ? 'Deactivate' : 'Activate'}</button></div></article>; })}{catalog && !entries.length && <p className="field-hint">No matching skills.</p>}</div>
    {catalog?.errors.map((error, index) => <p className="inline-error" key={index}>{error}</p>)}
    {detail && <details className="skill-detail" open><summary>{'$' + detail.name} instructions</summary><pre>{detail.body}</pre></details>}
    <form className="skill-import" onSubmit={event => { event.preventDefault(); change('add'); }}><input aria-label="Skill folder path" placeholder="Local skill folder containing SKILL.md" value={source} onChange={event => setSource(event.target.value)}/><button className="secondary-button" disabled={pending || !source.trim()}>Import folder</button></form>
  </Modal>;
}
function Configuration({ state, call, close }) {
  const provider = state.session?.profile || state.activeProfile;
  const saved = state.providers.find(item => item.name === provider)?.maxRetries ?? 5;
  const [value, setValue] = useState(saved), [pending, setPending] = useState(false);
  return <Modal title="Configuration" subtitle={'Request settings for ' + provider + '. Changes apply to the next turn.'} close={close}><form className="retry-form" onSubmit={async event => { event.preventDefault(); setPending(true); await call('configure', { key: 'maxRetries', value: Number(value) }); setPending(false); }}><label>Maximum provider retries<input type="number" min="0" max="20" step="1" required value={value} onChange={event => setValue(event.target.value)}/></label><p className="field-hint">Retry every failed model request, including authentication, validation, network, malformed response, and interrupted stream errors. Zero disables retries. Default waits are 1, 2, 4, 8, and 16 seconds, with server Retry-After used only above one second and capped at 30 seconds. Cancellation stops retries. Completed tools are preserved.</p><div className="form-actions"><button type="button" className="secondary-button" disabled={pending} onClick={async () => { const result = await call('configure', { key: 'maxRetries', value: 'default' }); if (result) setValue(5); }}>Reset to 5</button><button className="primary-button" disabled={pending}>Save retries</button></div></form></Modal>;
}
function App() {
  const [recapText, setRecapText] = useState('');
  const [workspaceOpen, setWorkspaceOpen] = useState(false), [terminalOpen, setTerminalOpen] = useState(false), [attachments, setAttachments] = useState([]), [skillOptions, setSkillOptions] = useState([]), [skillMenu, setSkillMenu] = useState(false);
  const [dismissedUpdate, setDismissedUpdate] = useState('');
  const [state, setState] = useState(null), [fatal, setFatal] = useState(''), [modal, setModal] = useState(null), [picker, setPicker] = useState(null), [toast, setToast] = useState('');
  const [draft, setDraft] = useState(''), [pastes, setPastes] = useState({}), [sending, setSending] = useState(false), [showThinking, setShowThinking] = useState(true), [inspector, setInspector] = useState(true), [seconds, setSeconds] = useState(0), [questionAnswer, setQuestionAnswer] = useState(''), [commandIndex, setCommandIndex] = useState(0);
  const input = useRef(), draftKey = useRef(null), drafts = useRef({}), turnStart = useRef(Date.now());
  const modelAnchor = useRef(), reasoningAnchor = useRef(), protocolAnchor = useRef();
  const closePicker = useCallback(() => setPicker(null), []);
  const busy = running(state?.status), session = state?.session;
  const preferences = state?.desktopSettings || DESKTOP_DEFAULTS;
  useEffect(() => { setShowThinking(preferences.showThinking); }, [preferences.showThinking]);
  useEffect(() => { setInspector(preferences.showInspector); }, [preferences.showInspector]);
  useEffect(() => {
    const root = document.documentElement;
    const query = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => { root.dataset.theme = preferences.theme === 'system' ? query.matches ? 'light' : 'dark' : preferences.theme; };
    apply();
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, [preferences.theme]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.density = preferences.density;
    root.dataset.reducedMotion = String(preferences.reducedMotion);
    root.dataset.wrapCode = String(preferences.wrapCode);
    root.style.setProperty('--chat-font-size', preferences.chatFontSize + 'px');
    root.style.setProperty('--code-font-size', preferences.codeFontSize + 'px');
    root.style.setProperty('--accent-dark', { mint: '#9ed6bd', blue: '#8bbcff', violet: '#c4a3ff', amber: '#e2bd7c' }[preferences.accent]);
    root.style.setProperty('--accent-light', { mint: '#26704c', blue: '#285eae', violet: '#7542ad', amber: '#855b14' }[preferences.accent]);
  }, [preferences.density, preferences.reducedMotion, preferences.wrapCode, preferences.chatFontSize, preferences.codeFontSize, preferences.accent]);
  const attach = path => setAttachments(current => current.includes(path) ? current : [...current, path].slice(0, 20));
  useEffect(() => { setAttachments([]); setTerminalOpen(false); setWorkspaceOpen(false); }, [state?.project, session?.id]);
  const { scroll, content, onScroll, onWheel, showLatest, jumpToLatest } = useConversationScroll(session?.id || state?.project);
  useEffect(() => { setPicker(null); }, [busy, session?.id, modal]);
  async function call(action, args = {}) {
    try { const result = await api.invoke(action, args); if (result?.providers) setState(result); else if (result?.session && action === 'skills' && ['use', 'off'].includes(args.action)) setState(current => ({ ...current, session: result.session })); return result; }
    catch (error) { setToast(error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')); return null; }
  }
  useEffect(() => {
    if (!api) { setFatal('The secure Rodas desktop bridge is unavailable. Open this app through Electron.'); return; }
    let active = true;
    const unsub = api.subscribe(next => { if (active) setState(next); });
    api.invoke('bootstrap').then(next => { if (active) setState(next); }).catch(error => { if (active) setFatal(error.message); });
    return () => { active = false; unsub(); };
  }, []);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), 7000); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => {
    const key = session?.id || state?.project || 'new';
    if (draftKey.current === key) return;
    draftKey.current = key;
    let saved = drafts.current[key];
    if (!saved) { try { saved = JSON.parse(localStorage.getItem('rodas-draft:' + key)); } catch {} }
    setDraft(saved?.text || ''); setPastes(saved?.pastes || {});
  }, [session?.id, state?.project]);
  useEffect(() => {
    if (!draftKey.current) return;
    drafts.current[draftKey.current] = { text: draft, pastes };
    try { if (draft) localStorage.setItem('rodas-draft:' + draftKey.current, JSON.stringify({ text: draft, pastes })); else localStorage.removeItem('rodas-draft:' + draftKey.current); } catch {}
  }, [draft, pastes]);
  useLayoutEffect(() => { if (input.current) { input.current.style.height = 'auto'; input.current.style.height = Math.min(input.current.scrollHeight, 170) + 'px'; } }, [draft]);
  useEffect(() => { if (!busy) return; turnStart.current = Date.now(); setSeconds(0); const timer = setInterval(() => setSeconds(Math.floor((Date.now() - turnStart.current) / 1000)), 1000); return () => clearInterval(timer); }, [busy, session?.id]);
  const suggestions = draft.startsWith('/') && !draft.includes('\n') ? commands.filter(item => item[0].startsWith(draft.split(' ')[0])) : [];
  useEffect(() => { setCommandIndex(0); }, [draft]);
  useEffect(() => { document.querySelector('.command-menu > .selected')?.scrollIntoView({ block: 'nearest' }); }, [commandIndex, suggestions.length]);
  async function command(action, argument = '') {
    if (action === 'compact') { if (sending) return; setSending(true); try { await call('compact'); } finally { setSending(false); } }
    if (action === 'recap') { setRecapText('Generating recap with the selected model...'); setModal('recap'); const result = await call('recap'); setRecapText(result?.text || 'Unable to generate recap. Check the error notification.'); }
    if (action === 'protocol') {
      if (busy) { setToast('Change API protocol after the current turn finishes.'); return; }
      if (argument.trim()) { if (!await call('setProtocol', { protocol: argument.trim() })) return; }
      else setPicker('protocol');
    }
    else if (['model', 'reasoning'].includes(action)) {
      if (busy) setToast('Change model or reasoning after the current turn finishes.');
      else setPicker(action);
    }
    else if (['settings', 'permissions', 'help', 'skills', 'config', 'status', 'resume', 'mcp'].includes(action)) {
      if (action === 'skills' && argument.trim()) {
        const [operation, ...parts] = argument.trim().split(/\s+/), name = parts.join(' ');
        const result = await call('skills', { action: operation, name, source: name.replace(/^("|')|("|')$/g, '') });
        if (!result) return;
      }
      if (action === 'config' && argument.trim()) {
        const [operation, key, value, ...extra] = argument.trim().split(/\s+/);
        if (operation !== 'set' || key !== 'maxRetries' || !value || extra.length) { setToast('Use /config set maxRetries <0-20|default>.'); return; }
        const result = await call('configure', { key, value: value === 'default' ? value : Number(value) });
        if (!result) return;
      }
      setModal(action);
    }
    else if (action === 'continue') { if (sending) return; setSending(true); await call('continueTask'); setSending(false); }
    else if (action === 'stop') { if (busy) await call('cancel'); else setToast('No task is running.'); }
    else if (action === 'thinking') await call('saveDesktopSettings', { settings: { showThinking: !showThinking } });
    else if (action === 'new') await call('newSession');
    else if (action === 'plan' || action === 'edit') { if (!session) await call('newSession'); await call('setMode', { mode: action }); }
    else if (action === 'clearqueue') await call('clearQueue');
    else if (action === 'export') { const result = await call('export'); if (result?.path) setToast('Exported to ' + result.path); }
    else if (action === 'backup') { const result = await call('backup'); if (result?.path) setToast('Backup saved to ' + result.path); }
    else if (action === 'importBackup') await call('importBackup');
    setDraft('');
  }
  async function send(timing = 'steer') {
    if (sending || !draft.trim()) return;
    if (draft.startsWith('/')) {
      const exact = parseCommand(draft);
      if (exact?.error) { setToast(exact.error); return; }
      if (exact) { await command(exact.action, exact.argument); return; }
      if (!draft.trim().includes(' ') && suggestions[commandIndex]) { await command(suggestions[commandIndex][2]); return; }
      setToast('Unknown command. Type / to see available commands.'); return;
    }
    setSending(true);
    const text = Object.entries(pastes).reduce((text, [token, value]) => text.replaceAll(token, value), draft);
    jumpToLatest();
    const result = await call('send', { text, timing, attachments });
    if (result) { setDraft(''); setPastes({}); setAttachments([]); }
    setSending(false); input.current?.focus();
  }
  function keydown(event) {
    if (event.key === 'Tab' && event.shiftKey) { event.preventDefault(); if (session) call('setMode', { mode: session.taskMode === 'plan' ? 'edit' : 'plan' }); return; }
    if (suggestions.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setCommandIndex(i => (i + (event.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length); return; }
    if (event.key === 'Tab' && suggestions.length) { event.preventDefault(); if (!draft.trim().includes(' ')) setDraft(suggestions[commandIndex][0]); return; }
    if (event.key === 'Tab' && busy && draft.trim()) { event.preventDefault(); send('after'); return; }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && (preferences.sendShortcut === 'enter' || event.ctrlKey || event.metaKey)) { event.preventDefault(); send(); }
    if (event.key === 'Escape' && busy) { event.preventDefault(); call('cancel'); }
  }
  if (fatal) return <div className="fatal"><span className="brand-glyph">◇</span><h1>Rodas couldn’t open</h1><p>{fatal}</p><button onClick={() => location.reload()}>Try again</button></div>;
  if (!state) return <div className="loading"><span className="brand-glyph">◇</span><LoaderCircle className="spin" size={20}/><p>Opening your workspace...</p></div>;
  const request = state.requests.find(item => item.blocking !== false) || state.requests[0];
  const question = request?.kind === 'question' ? request.args[0] : null;
  const sessionList = state.sessions.filter(item => state.project ? item.cwd === state.project : item.chatOnly);
  const groups = groupTranscript(session?.history);
  const hasLive = busy || !!state.liveText;
  if (hasLive && groups.at(-1)?.type !== 'response') groups.push({ type: 'response', key: 'live', turns: [] });
  const liveContent = <>
    {busy && state.liveThinking && showThinking && <Thinking text={state.liveThinking} live/>}
    {state.liveText && <div className="markdown streaming"><Markdown components={{ a: ({children}) => <span className="text-link">{children}</span>, img: () => null }}>{state.liveText}</Markdown></div>}
    {busy && <div className="working" role="status"><span className="working-orbit"/><span>{state.tool ? 'Running ' + state.tool.name : state.activity || 'Working'}</span><span className="elapsed">{elapsed(seconds)}</span></div>}
    {state.tool && <details className="live-tool"><summary><Terminal size={13}/> {state.tool.name}</summary><pre>{JSON.stringify(state.tool.arguments, null, 2)}</pre></details>}
  </>;
  return <div className="app-shell">
    {modal === 'recap' && <Modal title="Conversation recap" close={() => setModal(null)} wide><pre style={{ whiteSpace: 'pre-wrap', overflow: 'auto', maxHeight: '65vh' }}>{recapText}</pre></Modal>}
    <div className="titlebar"><div className="brand"><span className="brand-glyph">◇</span>RODAS <span>DESKTOP</span></div><div className="titlebar-center">{state.project || 'Chat without a project'}</div><span className="preview-label">{state.version.split(' ')[0]} preview</span></div>
    <div className="workspace">
      <aside className="sidebar"><div className="project-area"><button className="project-button" onClick={() => call('chooseProject')}><span className="project-icon"><Folder size={19}/></span><span><small>WORKSPACE</small><strong>{basename(state.project)}</strong></span><ChevronDown size={15}/></button>{state.projects.length > 1 && <select aria-label="Recent projects" value={state.project || ''} onChange={e => call('selectProject', { path: e.target.value })}>{state.projects.map(path => <option key={path} value={path}>{basename(path)}</option>)}</select>}<button className="secondary-button" onClick={() => call('useChatWorkspace')}>Chat without a project</button></div>
        <button className="new-chat" onClick={() => call('newSession')}><Plus size={17}/> New conversation <kbd>+</kbd></button>
        <div className="section-label conversation-label">CONVERSATIONS <span>{sessionList.length}</span></div>
        <nav className="conversations" aria-label="Conversations">{sessionList.map(item => { const task = state.tasks.find(t => t.id === item.id && running(t.status)); return <div key={item.id} className={'conversation-row ' + (session?.id === item.id ? 'selected' : '')}><button className="conversation-select" onClick={() => call('openSession', { id: item.id })}>{task ? <span className="live-dot"/> : <MessageSquare size={14}/>}<span>{item.title}</span>{task?.waiting > 0 && <span className="waiting-dot"/>}</button><IconButton title={'Delete conversation: ' + item.title} className="icon-button delete-conversation" onClick={async () => { const result = await call('deleteSession', { id: item.id }); if (result && !result.sessions.some(entry => entry.id === item.id)) { delete drafts.current[item.id]; try { localStorage.removeItem('rodas-draft:' + item.id); } catch {} } }}><Trash2 size={14}/></IconButton></div>; })}{!sessionList.length && <p className="sidebar-empty">Your conversations will appear here.</p>}</nav>
        <div className="sidebar-bottom"><div className="engine-status"><span className="status-dot"/><div><strong>Shared Rodas engine</strong><small>CLI {state.engineVersion} · Desktop preview</small></div></div><button onClick={() => setModal('skills')}><Sparkles size={16}/> Skills <span>{session?.skills?.length || 0} active</span></button><button onClick={() => setModal('mcp')}><Terminal size={16}/> MCP <span>Servers & tools</span></button><button onClick={() => setModal('settings')}><Settings2 size={16}/> Settings <span>Providers & keys</span></button><button onClick={() => setModal('help')}><CircleHelp size={16}/> Shortcuts & help</button></div>
      </aside>
      {workspaceOpen && state.project && <WorkspacePanel project={state.project} sessionId={session?.id} busy={busy} call={call} attach={attach} close={() => setWorkspaceOpen(false)}/>}
      <main className="main-pane"><header className="conversation-header"><div><span className="breadcrumb">{basename(state.project)} <ChevronRight size={12}/></span><strong>{session?.title || 'New conversation'}</strong></div><div className="header-actions">{session?.taskMode === 'plan' && <span className="plan-badge">PLAN MODE</span>}<IconButton title="Export conversation" disabled={!session} onClick={() => command('export')}><Download size={16}/></IconButton><IconButton title={inspector ? 'Hide task details' : 'Show task details'} onClick={() => setInspector(!inspector)}>{inspector ? <PanelRightClose size={17}/> : <PanelRightOpen size={17}/>}</IconButton></div></header>
        <div className="conversation-scroll" ref={scroll} onScroll={onScroll} onWheel={onWheel} tabIndex={0} aria-label="Conversation transcript">
          <div className="conversation-content" ref={content}>
            {!session?.history.length && !busy && <div className="welcome"><div className="welcome-project"><FolderOpen size={18}/>{state.project ? basename(state.project) : 'Rodas Desktop'}</div><h1>What would you like to work on?</h1><p>Ask a question, make a change, or start with a plan.</p><div className="starter-grid">{[['Explore the project', 'Explore the codebase and explain its architecture, entry points, and how to run its tests.', FolderOpen, 'Find your way around the code'], ['Build a feature', 'Help me build a new feature. First inspect this project and ask me what I want to create.', Code2, 'Turn an idea into working code'], ['Review changes', 'Review this project for a concrete bug. Explain the issue and propose a fix with tests.', Search, 'Look for bugs and missing tests'], ['Plan a task', 'Inspect this project and help me plan the next improvement. Ask what I want to work on first.', GitBranch, 'Work through the approach first']].map(([title,prompt,Icon,description]) => <button key={title} onClick={async () => { if (title === 'Plan a task' && state.project) { if (!session) await call('newSession'); await call('setMode', { mode: 'plan' }); } setDraft(prompt); input.current?.focus(); }}><Icon size={18}/><span><strong>{title}</strong><small>{description}</small></span><ChevronRight size={14}/></button>)}</div>{!state.project && <button className="open-project-cta" onClick={() => call('chooseProject')}><FolderOpen size={15}/> Open a project</button>}</div>}
            {groups.map((group, index) => group.type === 'user' ? <Message key={group.key} turn={group.turn} onDelete={!busy && Number.isInteger(group.turn.deleteIndex) ? () => call('deleteFailedMessage', { sessionId: session.id, index: group.turn.deleteIndex, text: group.turn.text }) : undefined}/> : <ResponseGroup key={group.key} turns={group.turns} session={session} live={hasLive && index === groups.length - 1}>{hasLive && index === groups.length - 1 && liveContent}</ResponseGroup>)}
            {state.error && <div className="error-banner" role="alert"><strong>Task needs attention</strong><p>{state.error}</p><span>Your saved conversation is preserved. Review the result before continuing.</span>{!busy && <button className="secondary-button" onClick={() => call('continueTask')}>Continue from saved context</button>}</div>}
            {state.daemonWarning && <div className="error-banner"><p>{state.daemonWarning}</p></div>}
          </div>
        </div>
        {showLatest && <button className="jump-latest" onClick={jumpToLatest}><ArrowDown size={14}/> Jump to latest</button>}
        {terminalOpen && <TerminalPanel state={state.terminal} call={call} close={() => setTerminalOpen(false)}/>}
        <div className="composer-area">
          <div className="workspace-controls"><button disabled={!state.project} onClick={() => setWorkspaceOpen(value => !value)}><Folder size={14}/> Files & changes</button><button disabled={!state.project} onClick={async () => { if (!terminalOpen && !state.terminal?.running && !await call('terminalOpen')) return; setTerminalOpen(value => !value); }}><Terminal size={14}/> Terminal</button><button onClick={async () => { const result = await call('skills'); if (result) { setSkillOptions(result.entries); setSkillMenu(value => !value); } }}><Sparkles size={14}/> Mention skill</button></div>
          {!!attachments.length && <div className="attachment-chips" aria-label="Attached files">{attachments.map(path => <span key={path} title={path}><FileCode2 size={13}/>{path}<button aria-label={'Remove attachment ' + path} onClick={() => setAttachments(current => current.filter(value => value !== path))}><X size={12}/></button></span>)}</div>}
          {skillMenu && <div className="skill-mention-menu">{skillOptions.map(skill => <button key={skill.name} title={skill.description} onClick={() => { setDraft(value => value + (value && !/\s$/.test(value) ? ' ' : '') + '$' + skill.name + ' '); setSkillMenu(false); input.current?.focus(); }}>{'$' + skill.name}</button>)}</div>}
          {request && <div className="approval-card"><div className="approval-heading">{question ? <CircleHelp size={18}/> : <ShieldCheck size={18}/>}<strong>{question ? 'Rodas has a question' : 'Approval required'}</strong><span>{state.requests.length > 1 ? state.requests.length + ' pending' : question?.wait === false ? state.activity === 'Waiting for your answer' ? 'Independent work finished' : 'Working while you answer' : 'Waiting for you'}</span></div><p>{question?.question || request.args[0]}</p>{!question && <pre>{typeof request.args[1] === 'string' ? request.args[1] : JSON.stringify(request.args[1], null, 2)}</pre>}
            {question ? <><div className="question-options">{question.options?.map(option => <button key={option} onClick={() => call('reply', { id: request.id, value: option })}>{option}</button>)}</div><form className="question-answer" onSubmit={async e => { e.preventDefault(); if (await call('reply', { id: request.id, value: questionAnswer })) setQuestionAnswer(''); }}><input aria-label="Your answer" placeholder="Or type your answer..." value={questionAnswer} onChange={e => setQuestionAnswer(e.target.value)}/><button className="primary-button" disabled={!questionAnswer.trim()}>Answer</button><button type="button" className="text-button" onClick={() => call('reply', { id: request.id, value: null })}>Skip</button></form></> : <div className="approval-actions"><button className="secondary-button" onClick={() => call('reply', { id: request.id, value: false })}>Deny</button><button className="primary-button" onClick={() => call('reply', { id: request.id, value: true })}>Allow once</button></div>}
          </div>}
          {!!session?.pendingMessages.length && <div className="queued-messages"><Clock3 size={13}/><span>{session.pendingMessages.length} queued · {session.pendingMessages[0].timing === 'after' ? 'After this turn' : 'At the next step'}: {session.pendingMessages[0].text.slice(0, 100)}</span><button onClick={() => call('clearQueue')}>Clear</button></div>}
          {!!session?.skills?.length && <div className="active-skills" aria-label="Active skills">{session.skills.map(name => <button key={name} onClick={() => setModal('skills')} title="Manage active skills">{'$' + name}</button>)}</div>}
          <div className={'composer ' + (session?.taskMode === 'plan' ? 'plan-composer' : '')}>
            {!!suggestions.length && <div className="command-menu" role="listbox" aria-label="Commands">{suggestions.map(([name,description,action],i) => <button key={name} role="option" aria-selected={commandIndex === i} className={commandIndex === i ? 'selected' : ''} onMouseDown={e => e.preventDefault()} onClick={() => command(action, draft.trim().startsWith(name + ' ') ? draft.trim().slice(name.length).trim() : '')}><code>{name}</code><span>{description}</span>{i === commandIndex && <kbd>↵</kbd>}</button>)}</div>}
            {session?.taskMode === 'plan' && <div className="plan-composer-label"><GitBranch size={13}/> PLAN MODE <span>Explore and plan. File changes are disabled.</span></div>}
            <textarea ref={input} aria-label="Message Rodas" placeholder={state.project ? busy ? 'Steer the task, or queue what comes next...' : 'Ask Rodas to build, fix, or explore...' : 'Ask a question or use your MCP tools...'} value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={keydown} onPaste={event => {
              const text = event.clipboardData.getData('text');
              if (text.length < preferences.pasteThreshold) return;
              event.preventDefault(); const token = '[Pasted content ' + text.length.toLocaleString() + ' chars #' + Date.now().toString(36) + ']';
              const start = event.currentTarget.selectionStart, end = event.currentTarget.selectionEnd;
              setPastes(current => ({ ...current, [token]: text })); setDraft(current => current.slice(0, start) + token + current.slice(end));
            }} rows={2}/>
            <div className="composer-toolbar"><div className="composer-controls"><button ref={modelAnchor} className="model-button" disabled={busy} aria-label="Choose model" aria-haspopup="listbox" aria-expanded={picker === 'model'} title={'Provider: ' + (session?.profile || state.activeProfile)} onClick={() => setPicker(picker === 'model' ? null : 'model')}><span>{session?.model || state.providers.find(p => p.name === state.activeProfile)?.model || 'Select a model'}</span><ChevronDown size={12}/></button><button ref={reasoningAnchor} className="reasoning-button" disabled={busy || !state.reasoning?.model} aria-label={'Reasoning effort: ' + reasoningTitle(state.reasoning?.effort || 'default')} aria-haspopup="listbox" aria-expanded={picker === 'reasoning'} title="Reasoning effort" onClick={() => setPicker(picker === 'reasoning' ? null : 'reasoning')}><Brain size={14}/><span>{reasoningTitle(state.reasoning?.effort || 'default')}</span><ChevronDown size={12}/></button><button ref={protocolAnchor} className="reasoning-button" disabled={busy} aria-label="Choose API protocol" aria-haspopup="listbox" aria-expanded={picker === 'protocol'} title="API protocol for this model" onClick={() => setPicker(picker === 'protocol' ? null : 'protocol')}><Code2 size={14}/><span>{session?.protocol || state.providers.find(p => p.name === state.activeProfile)?.protocol || 'Protocol'}</span><ChevronDown size={12}/></button><button className={'mode-button ' + (session?.taskMode === 'plan' ? 'plan-active' : '')} onClick={async () => { if (!session) await call('newSession'); await call('setMode', { mode: session?.taskMode === 'plan' ? 'edit' : 'plan' }); }}><GitBranch size={13}/>{session?.taskMode === 'plan' ? 'Plan' : 'Edit'}<kbd>⇧ Tab</kbd></button></div><div className="send-controls">{busy && <IconButton title="Stop current turn (Esc)" onClick={() => call('cancel')}><Square size={14} fill="currentColor"/></IconButton>}<button className="send-button" aria-label={busy ? 'Send at next step' : 'Send message'} disabled={!draft.trim() || sending} onClick={() => send()}>{sending ? <LoaderCircle className="spin" size={18}/> : <ArrowUp size={19}/>}</button></div></div>
          </div>
          <div className="composer-caption"><span><kbd>{preferences.sendShortcut === 'ctrl-enter' ? 'Ctrl / ⌘ ↵' : '↵'}</kbd> {busy ? 'next step' : 'send'} <span className="caption-dot">·</span> <kbd>⇧ ↵</kbd> newline {busy && <><span className="caption-dot">·</span><kbd>Tab</kbd> queue after turn <span className="caption-dot">·</span><kbd>Esc</kbd> stop</>}</span><button onClick={() => setModal('permissions')}><ShieldCheck size={12}/>{session?.permission || 'ask'}</button></div>
        </div>
      </main>
      {inspector && <aside className="inspector"><div className="inspector-title">TASK DETAILS <span className={'status-pill ' + (busy ? 'active' : '')}>{busy ? state.status : 'Ready'}</span></div><section><div className="section-label">ENVIRONMENT</div><div className="detail-pair"><span>Project</span><strong title={state.project}>{basename(state.project)}</strong></div><div className="detail-pair"><span>Provider</span><strong>{session?.profile || state.activeProfile}</strong></div><div className="detail-pair"><span>Protocol</span><strong>{session?.protocol || 'Not selected'}</strong></div><div className="detail-pair"><span>Mode</span><strong className={session?.taskMode === 'plan' ? 'plan-text' : ''}>{session?.taskMode === 'plan' ? 'Plan' : 'Edit'}</strong></div></section>
        <section><div className="section-label">CONTEXT & USAGE</div><div className="context-meter"><span style={{ width: Math.min(100, 100 - (state.context?.percentLeft ?? 100)) + '%' }}/></div><div className="context-info"><span>{state.context ? Math.max(0, state.context.percentLeft).toFixed(0) + '% context left' : 'Updates when a turn starts'}</span><span>{session?.compactions || 0} compactions</span></div><div className="usage-grid"><div><span>Input tokens</span><strong>{compact(session?.usage?.input)}</strong></div><div><span>Output tokens</span><strong>{compact(session?.usage?.output)}</strong></div></div></section>
        {state.context && <section aria-label="Model context limits"><div className="detail-pair"><span>Context window</span><strong>{compact(state.context.window)}</strong></div><div className="detail-pair"><span>Output reserved</span><strong>{compact(state.context.reserved)}</strong></div><div className="detail-pair"><span>Limit source</span><strong>{state.context.source || 'Estimate'}</strong></div><p className="field-hint">Automatic compaction starts near 80% of the input budget. Original turns remain saved.</p></section>}
        <ReleaseDetails state={state}/>
        {!!state.accountLines.length && <section title={state.accountDetails}><div className="section-label">RODAS ROUTER <button onClick={() => call('refreshAccount')}>Refresh</button></div>{state.accountLines.map((line,i) => <p className="account-line" key={i}>{line}</p>)}</section>}
        <section><div className="section-label">PLAN</div>{session?.plan?.length ? <ol className="plan-list">{session.plan.map((step,i) => <li key={i} className={step.status}><span>{step.status === 'complete' ? <Check size={12}/> : i + 1}</span><div>{step.title}<small>{step.status}</small></div></li>)}</ol> : <div className="inspector-empty"><GitBranch size={19}/><p>Plans appear here as Rodas breaks down the work.</p></div>}</section>
        <section><div className="section-label">SUBAGENTS <button onClick={() => setModal('permissions')}>Manage</button></div>{session?.subagents?.length ? session.subagents.map(child => <details className="child-agent" key={child.id}><summary><Users size={14}/>{child.name}<span>{child.status}</span></summary><p>{child.task}</p><pre>{child.report || child.error}</pre></details>) : <div className="inspector-empty"><Users size={19}/><p>{session?.subagentPermission === 'disabled' || !session ? 'Delegation is off. You decide when to enable it.' : 'Subagents are enabled for this conversation.'}</p></div>}</section>
        <div className="background-note"><Clock3 size={16}/><p>Tasks continue when you close this window. Reopen the conversation to reconnect. Use Stop to end a turn.</p></div>
      </aside>}
    </div>
    <footer className="statusbar"><span><span className={'status-dot ' + (busy ? 'busy' : '')}/>{busy ? 'Task ' + state.status : 'Rodas Desktop Preview'} <span className="statusbar-divider">/</span> {basename(state.project)}</span><span>{state.accountLines[0] || 'Native protocols. Shared engine.'}<span className="statusbar-divider">/</span><button onClick={() => setShowThinking(!showThinking)}>Thinking {showThinking ? 'visible' : 'hidden'}</button></span></footer>
    {state.update?.status === 'available' && state.update.available?.version !== dismissedUpdate && <Modal title="Rodas Desktop update available" subtitle={'Version ' + state.update.available.version + ' is ready.'} close={() => setDismissedUpdate(state.update.available.version)}><div className="session-status"><p>Your saved conversations will be preserved. Download the verified installer to update.</p><button className="secondary-button" onClick={() => setDismissedUpdate(state.update.available.version)}>Later</button><button className="primary-button" onClick={() => call('installUpdate')}>Download and install</button></div></Modal>}
    {state.update?.status === 'downloading' && <div className="toast" role="status">Downloading and verifying Desktop update...</div>}
    {toast && <div className="toast" role="status"><span>{toast}</span><IconButton title="Dismiss" onClick={() => setToast('')}><X size={14}/></IconButton></div>}
    {picker === 'model' && <ModelPicker state={state} call={call} anchor={modelAnchor} close={closePicker}/>}
    {picker === 'reasoning' && <ReasoningPicker state={state} call={call} anchor={reasoningAnchor} close={closePicker}/>}
    {picker === 'protocol' && <ProtocolPicker state={state} call={call} anchor={protocolAnchor} close={closePicker}/>}
    {modal === 'mcp' && <McpSettings call={call} close={() => setModal(null)}/>}
    {modal === 'settings' && <ProviderSettings state={state} call={call} close={() => setModal(null)} openMcp={() => setModal('mcp')}/>}
    {modal === 'permissions' && <Permissions state={state} call={call} close={() => setModal(null)}/>}
    {modal === 'skills' && <Skills state={state} call={call} close={() => setModal(null)}/>}
    {modal === 'config' && <Configuration state={state} call={call} close={() => setModal(null)}/>}
    {modal === 'resume' && <Modal title="Resume conversation" subtitle="Saved conversations in this workspace." close={() => setModal(null)}><div className="resume-list">{sessionList.map(item => <button key={item.id} className="secondary-button" onClick={async () => { if (await call('openSession', { id: item.id })) setModal(null); }}>{item.title}</button>)}{!sessionList.length && <p>No saved conversations yet.</p>}</div></Modal>}
    {modal === 'status' && <Modal title="Conversation status" subtitle={session?.title || 'No conversation selected'} close={() => setModal(null)}><div className="session-status"><p>Status: {state.status}</p>{state.error && <p className='request-error'>{state.error}</p>}<p>Model: {session?.model || 'Not selected'}</p><p>Provider: {session?.profile || state.activeProfile}</p><p>Cumulative usage across requests: {session?.usage?.input || 0} input / {session?.usage?.output || 0} output tokens</p><p>Context left: {state.context ? Math.max(0, state.context.percentLeft).toFixed(0) + '%' : 'Available during a turn'} / Compactions: {session?.compactions || 0}</p><p>Active skills: {session?.skills?.join(', ') || 'None'}</p><ReleaseDetails state={state}/><h3>Queued messages</h3>{session?.pendingMessages?.length ? session.pendingMessages.map(item => <p key={item.id}>{item.timing === 'after' ? 'After turn: ' : 'Next step: '}{item.text}</p>) : <p>No queued messages.</p>}</div></Modal>}
    {modal === 'help' && <Modal title="Make yourself at home" subtitle="A few shortcuts to keep you moving." close={() => setModal(null)}><div className="help-list">{[['Enter', 'Send a message, or steer at the next step'], ['Shift + Enter', 'Insert a new line'], ['Tab while running', 'Queue your message after this turn'], ['Shift + Tab', 'Switch between Plan and Edit'], ['Esc in composer', 'Stop the current turn'], ['/', 'Browse commands; Tab to complete'], ['↑ / ↓ in model picker', 'Choose a model; Enter to select']].map(([keys, text]) => <div key={keys}><kbd>{keys}</kbd><span>{text}</span></div>)}</div><p className="help-note">Desktop and CLI share providers, sessions, tools, MCP, hooks, and skills. New desktop keys use a separate encrypted vault. This is an early desktop preview.</p></Modal>}
  </div>;
}
createRoot(document.getElementById('root')).render(<App/>);
