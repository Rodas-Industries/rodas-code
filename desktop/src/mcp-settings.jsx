import React, { useEffect, useState } from 'react';
export function McpSettings({ call, close }) {
  const [servers, setServers] = useState([]);
  const [form, setForm] = useState({ name: '', command: '', args: '[]', url: '', bearerEnv: '', enabled: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let mounted = true;
    call('mcp').then(result => { if (mounted && result) setServers(result.servers); });
    const keys = event => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', keys);
    return () => { mounted = false; window.removeEventListener('keydown', keys); };
  }, []);
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }));
  async function change(args) {
    setBusy(true); setError('');
    try {
      const result = await call('mcp', args);
      if (result) setServers(result.servers);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  async function save(event) {
    event.preventDefault();
    try {
      const server = form.url.trim() ? { url: form.url.trim(), ...(form.bearerEnv.trim() ? { bearerEnv: form.bearerEnv.trim() } : {}) } : { command: form.command.trim(), args: JSON.parse(form.args) };
      server.enabled = form.enabled;
      await change({ action: 'save', name: form.name, server });
    } catch (error) { setError(error.message); }
  }
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}><section className="modal wide" role="dialog" aria-modal="true" aria-label="MCP settings"><header><div><h2>MCP servers</h2><p>Shared with the CLI. Available with or without a project.</p></div><button className="secondary-button" onClick={close} autoFocus>Close</button></header><div className="settings-layout"><nav className="settings-nav">{servers.map(server => <div key={server.name}><button onClick={() => setForm({ ...server, command: server.command || '', url: server.url || '', bearerEnv: server.bearerEnv || '', args: JSON.stringify(server.args) })}>{server.name} {server.enabled ? 'Enabled' : 'Disabled'}</button><button disabled={busy} onClick={() => change({ action: server.enabled ? 'disable' : 'enable', name: server.name })}>{server.enabled ? 'Disable' : 'Enable'}</button><button disabled={busy} onClick={() => { if (window.confirm('Remove MCP server ' + server.name + '?')) change({ action: 'remove', name: server.name }); }}>Remove</button></div>)}<button onClick={() => setForm({ name: '', command: '', args: '[]', url: '', bearerEnv: '', enabled: true })}>Add server</button></nav><form className="provider-form" onSubmit={save}><h3>{form.name || 'Add MCP server'}</h3><label>Server name<input required pattern="[a-zA-Z0-9_-]{1,40}" value={form.name} onChange={event => set('name', event.target.value)}/></label><label>HTTP URL<input type="url" placeholder="https://example.com/mcp" value={form.url} onChange={event => set('url', event.target.value)}/></label>{form.url ? <label>Bearer token environment variable<input placeholder="MCP_API_KEY" value={form.bearerEnv} onChange={event => set('bearerEnv', event.target.value)}/></label> : <><label>Executable command<input required placeholder="npx" value={form.command} onChange={event => set('command', event.target.value)}/></label><label>Arguments (JSON array)<input value={form.args} placeholder={'["-y", "server-package"]'} onChange={event => set('args', event.target.value)}/></label></>}<label className="checkbox-label"><input type="checkbox" checked={form.enabled} onChange={event => set('enabled', event.target.checked)}/> Enabled</label><p className="field-hint">Changes apply when a new turn connects to MCP. Existing CLI environment settings are preserved. MCP tool calls follow conversation permissions.</p>{error && <p className="inline-error" role="alert">{error}</p>}<button className="primary-button" disabled={busy}>Save server</button></form></div></section></div>;
}
