import React, { useEffect, useState } from 'react';
import { DESKTOP_DEFAULTS } from '../electron/preferences.mjs';

export function SettingToggle({ name, description, checked, onChange }) {
  return <label className="setting-toggle"><span><strong>{name}</strong><small>{description}</small></span><input type="checkbox" role="switch" aria-label={name} checked={checked} onChange={event => onChange(event.target.checked)}/></label>;
}

export function DesktopPreferences({ section, state, call }) {
  const saved = JSON.stringify(state.desktopSettings || DESKTOP_DEFAULTS);
  const [form, setForm] = useState(JSON.parse(saved)), [pending, setPending] = useState(false), [notice, setNotice] = useState('');
  useEffect(() => { setForm(JSON.parse(saved)); }, [saved]);
  const set = (key, value) => { setForm(current => ({ ...current, [key]: value })); setNotice(''); };
  const toggle = (key, name, description) => <SettingToggle name={name} description={description} checked={form[key]} onChange={value => set(key, value)}/>;
  const dirty = JSON.stringify(form) !== saved;
  return <form className="desktop-preferences provider-form" onSubmit={async event => {
    event.preventDefault(); setPending(true);
    if (await call('saveDesktopSettings', { settings: form })) setNotice('Desktop preferences saved.');
    setPending(false);
  }}>
    {section === 'appearance' && <>
      <h3>Appearance</h3><p className="field-hint">Adjust the reading experience. Changes apply when saved.</p>
      <div className="form-row"><label>Theme<select value={form.theme} onChange={event => set('theme', event.target.value)}><option value="dark">Dark</option><option value="dim">Dim</option><option value="light">Light</option><option value="system">Match system</option></select></label><label>Accent color<select value={form.accent} onChange={event => set('accent', event.target.value)}><option value="mint">Mint</option><option value="blue">Blue</option><option value="violet">Violet</option><option value="amber">Amber</option></select></label></div>
      <div className="form-row"><label>Chat font size<input type="number" min="12" max="22" required value={form.chatFontSize} onChange={event => set('chatFontSize', Number(event.target.value))}/></label><label>Code font size<input type="number" min="10" max="20" required value={form.codeFontSize} onChange={event => set('codeFontSize', Number(event.target.value))}/></label></div>
      <label>Conversation spacing<select value={form.density} onChange={event => set('density', event.target.value)}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label>
      {toggle('wrapCode', 'Wrap code lines', 'Wrap long code blocks and tool output instead of scrolling horizontally.')}
      {toggle('reducedMotion', 'Reduce motion', 'Turn off decorative animations and transitions. Your system preference is also respected.')}
      {toggle('showInspector', 'Show task details by default', 'Keep the task details sidebar visible when opening Desktop.')}
    </>}
    {section === 'chat' && <>
      <h3>Chat & startup</h3><p className="field-hint">Control message input, thinking, and how Desktop reopens.</p>
      <label>Send message with<select value={form.sendShortcut} onChange={event => set('sendShortcut', event.target.value)}><option value="enter">Enter</option><option value="ctrl-enter">Ctrl / Command + Enter</option></select></label>
      <p className="field-hint">Shift + Enter always inserts a new line. With Ctrl / Command + Enter selected, Enter also inserts a new line.</p>
      <label>Fold pasted text above this character count<input type="number" min="200" max="20000" required value={form.pasteThreshold} onChange={event => set('pasteThreshold', Number(event.target.value))}/></label>
      {toggle('showThinking', 'Show live thinking', 'Display provider thinking while it is being generated. Saved thinking remains available to expand.')}
      {toggle('restoreConversation', 'Restore the last conversation on startup', 'Reconnect to the selected conversation when you reopen Desktop.')}
      <div className="form-divider"/><h3>Notifications</h3>
      {toggle('completionNotifications', 'Task completion notifications', 'Show a system notification when the selected task finishes.')}
      {toggle('attentionNotifications', 'Questions, approvals, and errors', 'Show a system notification when the selected task needs your attention.')}
      {toggle('notifyOnlyUnfocused', 'Notify only when Desktop is unfocused', 'Avoid system notifications while you are already viewing Rodas.')}
      <p className="field-hint">Notifications contain no conversation text. Your operating system may suppress notifications.</p>
    </>}
    {section === 'updates' && <>
      <h3>Updates</h3><p className="field-hint">Desktop {state.engineVersion}. Installer downloads require your confirmation.</p>
      {toggle('automaticUpdateChecks', 'Check for updates automatically', 'Check at startup and periodically while the packaged app is open.')}
      <label>Update check interval<select value={form.updateIntervalMinutes} onChange={event => set('updateIntervalMinutes', Number(event.target.value))}>{[5, 15, 30, 60].map(value => <option key={value} value={value}>{value} minutes</option>)}</select></label>
      <button type="button" className="secondary-button" onClick={() => call('checkUpdates')}>Check for Desktop updates</button>
      <p className="field-hint">Status: {state.update?.status || 'idle'} {state.update?.error || ''}. Manual checks bypass the cache, even when automatic checking is disabled.</p>
    </>}
    {notice && <p className="save-notice" role="status">{notice}</p>}
    <div className="form-actions"><button type="button" className="text-button" disabled={pending} onClick={async () => { setPending(true); if (await call('saveDesktopSettings', { reset: true })) setNotice('Desktop preferences reset. Providers and conversation permissions are unchanged.'); setPending(false); }}>Reset Desktop preferences</button><button className="primary-button" disabled={pending || !dirty}>{pending ? 'Saving...' : 'Save preferences'}</button></div>
  </form>;
}

export function AgentPreferences({ state, call }) {
  const [provider, setProvider] = useState(state.session?.profile || state.activeProfile);
  const [form, setForm] = useState({}), [pending, setPending] = useState(false), [notice, setNotice] = useState('');
  const profile = state.providers.find(item => item.name === provider);
  const settings = state.desktopSettings || DESKTOP_DEFAULTS;
  const signature = JSON.stringify([provider, profile?.maxRetries, profile?.maxTokens, profile?.contextWindow, profile?.requestTimeoutMs, state.agentSettings?.maxSteps, settings.defaultMode, settings.defaultPermission]);
  useEffect(() => {
    setForm({ maxSteps: state.agentSettings?.maxSteps || 30, maxRetries: profile?.maxRetries ?? 5, maxTokens: profile?.maxTokens ?? '', contextWindow: profile?.contextWindow ?? '', requestTimeoutSeconds: (profile?.requestTimeoutMs ?? 600000) / 1000 });
    setNotice('');
  }, [signature]);
  const set = (key, value) => { setForm(current => ({ ...current, [key]: value })); setNotice(''); };
  return <div className="desktop-preferences provider-form"><h3>Agent & requests</h3><p className="field-hint">Changes apply to future turns. Current tools keep their existing permissions.</p>
    <div className="agent-defaults"><label>New conversation mode<select value={settings.defaultMode} onChange={event => call('saveDesktopSettings', { settings: { defaultMode: event.target.value } })}><option value="edit">Edit</option><option value="plan">Plan</option></select></label><label>New conversation permissions<select value={settings.defaultPermission} onChange={event => call('saveDesktopSettings', { settings: { defaultPermission: event.target.value } })}><option value="ask">Ask before acting</option><option value="read-only">Read only</option><option value="auto-edit">Allow file edits</option></select></label><p className="field-hint">Full access must be explicitly confirmed per conversation. Subagents remain disabled until you allow them.</p></div>
    <form onSubmit={async event => {
      event.preventDefault(); setPending(true);
      const result = await call('saveAgentSettings', { provider, maxSteps: Number(form.maxSteps), maxRetries: Number(form.maxRetries), maxTokens: form.maxTokens === '' ? null : Number(form.maxTokens), contextWindow: form.contextWindow === '' ? null : Number(form.contextWindow), requestTimeoutMs: Math.round(Number(form.requestTimeoutSeconds) * 1000) });
      if (result) setNotice('Agent settings saved for the next turn.');
      setPending(false);
    }}>
      <label>Request settings for provider<select value={provider} onChange={event => setProvider(event.target.value)}>{state.providers.map(item => <option key={item.name} value={item.name}>{item.label}</option>)}</select></label>
      <div className="form-row"><label>Maximum steps per turn<input required type="number" min="1" max="1000" value={form.maxSteps ?? ''} onChange={event => set('maxSteps', event.target.value)}/></label><label>Maximum request retries<input required type="number" min="0" max="20" value={form.maxRetries ?? ''} onChange={event => set('maxRetries', event.target.value)}/></label></div>
      <p className="field-hint">The step limit is shared with CLI. Retry limits apply to this provider. Zero retries disables automatic retrying.</p>
      <div className="form-row"><label>Maximum output tokens<input type="number" min="1" value={form.maxTokens ?? ''} placeholder="Provider default" onChange={event => set('maxTokens', event.target.value)}/></label><label>Context window tokens<input type="number" min="4096" value={form.contextWindow ?? ''} placeholder="Model default" onChange={event => set('contextWindow', event.target.value)}/></label></div>
      <p className="field-hint">Leave token limits blank to use existing model defaults. Output tokens must be smaller than an overridden context window.</p>
      <label>Request timeout in seconds<input required type="number" min="1" max="3600" step="1" value={form.requestTimeoutSeconds ?? ''} onChange={event => set('requestTimeoutSeconds', event.target.value)}/></label>
      {notice && <p className="save-notice" role="status">{notice}</p>}
      <div className="form-actions"><span>Shared with CLI for this provider.</span><button className="primary-button" disabled={pending}>{pending ? 'Saving...' : 'Save agent settings'}</button></div>
    </form></div>;
}
