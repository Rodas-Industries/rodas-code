import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, FileCode2, Folder, RefreshCw, X } from 'lucide-react';

export function WorkspacePanel({ project, sessionId, busy, call, attach, close }) {
  const [tab, setTab] = useState('files');
  const [directory, setDirectory] = useState('.');
  const [entries, setEntries] = useState([]);
  const [preview, setPreview] = useState(null);
  const [review, setReview] = useState(null);
  const [error, setError] = useState('');
  const generation = useRef(0);
  async function refresh() {
    const id = ++generation.current;
    setError('');
    const result = await call(tab === 'files' ? 'workspaceFiles' : 'gitReview', { path: directory });
    if (id !== generation.current) return;
    if (!result) { setError('Unable to load workspace. Check the notification for details.'); return; }
    if (tab === 'files') setEntries(result.entries); else setReview(result);
  }
  useEffect(() => { setDirectory('.'); setPreview(null); setEntries([]); setReview(null); }, [project]);
  useEffect(() => { refresh(); return () => { generation.current++; }; }, [project, sessionId, tab, directory]);
  return <aside className="workspace-panel" aria-label="Workspace files and changes">
    <header><strong>WORKSPACE</strong><button aria-label="Refresh workspace" onClick={refresh}><RefreshCw size={14}/></button><button aria-label="Close workspace" onClick={close}><X size={15}/></button></header>
    <div className="workspace-tabs">{['files', 'changes'].map(name => <button key={name} className={tab === name ? 'selected' : ''} onClick={() => setTab(name)}>{name === 'files' ? 'Files' : 'Git & checkpoints'}</button>)}</div>
    {error && <p role="alert">{error}</p>}
    {tab === 'files' ? <><div className="file-location"><button disabled={directory === '.'} onClick={() => setDirectory(directory.split('/').slice(0, -1).join('/') || '.')}>Up</button><span>{directory}</span></div><div className="file-list">{entries.map(entry => <div key={entry.path}><button title={entry.path} onClick={async () => { if (entry.directory) { setDirectory(entry.path); setPreview(null); } else setPreview(await call('previewFile', { path: entry.path })); }}>{entry.directory ? <Folder size={14}/> : <FileCode2 size={14}/>}<span>{entry.name}</span>{entry.directory && <ChevronRight size={13}/>}</button>{!entry.directory && <button aria-label={'Attach ' + entry.path} onClick={() => attach(entry.path)}>+</button>}</div>)}</div>{preview && <section className="file-preview"><strong>{preview.path}</strong><button onClick={() => attach(preview.path)}>Attach file</button><pre>{preview.text}</pre>{preview.truncated && <small>Preview limited to 100,000 characters.</small>}</section>}</> : review && <div className="git-review"><h3>Working tree</h3><pre>{review.status || 'No changes.'}</pre>{[['Unstaged diff', review.unstaged], ['Staged diff', review.staged]].map(([name, diff]) => <details key={name}><summary>{name}</summary><pre>{diff || 'No changes.'}</pre></details>)}<h3>File checkpoints</h3>{review.checkpoints.slice().reverse().map(entry => <div className="checkpoint-row" key={entry.id}><span title={entry.path}>{entry.path}<small>{entry.status} · {entry.at}</small></span><button disabled={busy || !['applied', 'pending'].includes(entry.status)} onClick={async () => { if (await call('restoreCheckpoint', { id: entry.id })) refresh(); }}>Restore</button></div>)}{!review.checkpoints.length && <p>Agent file edits create checkpoints automatically.</p>}</div>}
  </aside>;
}

export function TerminalPanel({ state, call, close }) {
  const [command, setCommand] = useState('');
  const output = useRef();
  const follow = useRef(true);
  useEffect(() => { if (follow.current && output.current) output.current.scrollTop = output.current.scrollHeight; }, [state?.output]);
  return <section className="desktop-terminal" aria-label="Project terminal"><header><strong>Terminal</strong><span>{state?.cwd}</span><button onClick={() => call(state?.running ? 'terminalStop' : 'terminalOpen')}>{state?.running ? 'Stop shell' : 'Start shell'}</button><button aria-label="Hide terminal" onClick={close}><X size={15}/></button></header><pre ref={output} onScroll={event => { const node = event.currentTarget; follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40; }}>{state?.output || 'Shell ready. Enter a command below.'}</pre><form onSubmit={async event => { event.preventDefault(); if (!command.trim()) return; if (await call('terminalInput', { id: state.id, text: command })) setCommand(''); }}><span>›</span><input aria-label="Terminal command" value={command} disabled={!state?.running} onChange={event => setCommand(event.target.value)} placeholder="Run a command in this project"/><button disabled={!state?.running || !command.trim()}>Run</button></form></section>;
}
