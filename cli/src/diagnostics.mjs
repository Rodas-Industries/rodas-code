export function redact(value, secrets = []) {
  if (typeof value === 'string') {
    let text = value;
    for (const secret of secrets.filter(item => typeof item === 'string' && item.length >= 3).sort((a, b) => b.length - a.length)) text = text.split(secret).join('[redacted]');
    return text.replace(/\b(Bearer\s+)[^\s,;"']+/gi, '$1[redacted]')
      .replace(/((?:api[_-]?key|access[_-]?token|authorization|password|client[_-]?secret)\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]');
  }
  if (Array.isArray(value)) return value.map(item => redact(item, secrets));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /^(?:apiKey|keyOverride|authorization|password|accessToken|bearerToken|credentials|secret|token)$/i.test(key) ? '[redacted]' : redact(item, secrets)]));
  return value;
}

export function recordDiagnostic(session, diagnostic) {
  const current = session.diagnostics || {};
  if (diagnostic.request) session.diagnostics = { ...diagnostic.request };
  else if (diagnostic.requestError) session.diagnostics = { ...current, error: diagnostic.requestError };
  else if (diagnostic.requestFinished) session.diagnostics = { ...current, ...diagnostic.requestFinished, error: undefined };
  else if (diagnostic.response) session.diagnostics = { ...current, response: diagnostic.response };
  else if (diagnostic.responseShape) session.diagnostics = { ...current, responseShape: diagnostic.responseShape };
  else if (diagnostic.requestId) session.diagnostics = { ...current, requestId: diagnostic.requestId };
  else if (diagnostic.retry) session.diagnostics = { ...current, retry: diagnostic.retry };
  else if (diagnostic.compatibility) session.diagnostics = { ...current, compatibility: diagnostic.compatibility };
  else return;
  session.requestLog = [...(session.requestLog || []), redact({ at: new Date().toISOString(), ...diagnostic })].slice(-200);
}

export function diagnosticSummary(session) {
  const item = session.diagnostics;
  if (!item) return 'No model request diagnostics yet.';
  const elapsedMs = item.error?.elapsedMs ?? item.elapsedMs;
  const lines = [
    'Request: ' + (item.provider || session.profile) + ' / ' + (item.model || session.model) + ' / ' + (item.protocol || session.protocol),
    'Attempt ' + (item.attempt || 1) + '/' + ((item.maxRetries || 0) + 1) + (elapsedMs !== undefined ? ' · ' + (elapsedMs / 1000).toFixed(1) + 's' : ''),
  ];
  const requestId = item.requestId || item.error?.requestId;
  if (requestId) lines.push('Request ID: ' + requestId);
  if (item.response) lines.push('HTTP: ' + item.response.status + ' · ' + (item.response.contentType || 'Unknown content type'));
  if (item.responseShape) lines.push('Parsed response: ' + JSON.stringify(item.responseShape));
  if (item.error) lines.push('Error: ' + item.error.message);
  return redact(lines.join('\n'));
}
