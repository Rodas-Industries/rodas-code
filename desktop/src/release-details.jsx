import React from 'react';

export function ReleaseDetails({ state }) {
  const diagnostics = state.diagnostics || state.session?.diagnostics;
  const tasks = state.session?.backgroundTasks || [];
  return <>
    {diagnostics && <section aria-label="Request diagnostics"><div className="section-label">LATEST REQUEST</div>
      <div className="detail-pair"><span>Model</span><strong>{diagnostics.model}</strong></div>
      <div className="detail-pair"><span>API protocol</span><strong>{diagnostics.protocol || state.session?.protocol}</strong></div>
      <div className="detail-pair"><span>Attempt</span><strong>{diagnostics.attempt || 1} / {(diagnostics.maxRetries ?? 0) + 1}</strong></div>
      {(diagnostics.error?.elapsedMs ?? diagnostics.elapsedMs) !== undefined && <div className="detail-pair"><span>Duration</span><strong>{((diagnostics.error?.elapsedMs ?? diagnostics.elapsedMs) / 1000).toFixed(1)}s</strong></div>}
      {(diagnostics.requestId || diagnostics.error?.requestId) && <div className="request-id"><span>Request ID</span><code>{diagnostics.requestId || diagnostics.error.requestId}</code></div>}
      {diagnostics.error && <p className="request-error">{diagnostics.error.message}</p>}
      {diagnostics.response && <div className="detail-pair"><span>HTTP response</span><strong>{diagnostics.response.status} · {diagnostics.response.contentType}</strong></div>}
      {diagnostics.responseShape?.usage && <details><summary>Token usage for this request</summary><pre>{JSON.stringify(diagnostics.responseShape.usage, null, 2)}</pre></details>}
      {diagnostics.responseShape && <><div className="detail-pair"><span>Received output</span><strong>{diagnostics.responseShape.textChars} text characters · {diagnostics.responseShape.thinkingChars} thinking characters · {diagnostics.responseShape.toolCalls} tool calls</strong></div><p>{diagnostics.responseShape.truncated ? 'Provider marked this output as incomplete.' : 'Output was not marked as truncated.'}</p></>}
    </section>}
    {!!state.session?.requestLog?.length && <details><summary>Request history ({state.session.requestLog.length} events)</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '40vh', overflow: 'auto' }}>{JSON.stringify(state.session.requestLog, null, 2)}</pre></details>}
    {!!tasks.length && <section aria-label="Background tasks"><div className="section-label">BACKGROUND TASKS <span>{tasks.filter(task => task.status === 'running').length} running</span></div>
      {tasks.map(task => <details className="background-task" key={task.id}><summary><span className={'task-dot ' + task.status}/><span>{task.tool}</span><small>{task.status}</small></summary><code>{task.id}</code><pre>{task.result?.text || task.output || 'Waiting for output...'}</pre></details>)}
    </section>}
  </>;
}
