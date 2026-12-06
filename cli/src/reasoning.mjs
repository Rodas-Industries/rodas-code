export function reasoningText(native) {
  const text = value => typeof value === 'string' ? value : '';
  const summary = (value, separator = '') => (Array.isArray(value) ? value : value ? [value] : []).map(part => typeof part === 'string' ? part : text(part?.text)).filter(Boolean).join(separator);
  if (Array.isArray(native)) return native.map(part => part.type === 'thinking' ? text(part.thinking) : part.type === 'reasoning' ? summary(part.summary, '\n\n') || summary((part.content || []).filter(item => item.type === 'reasoning_text'), '\n\n') : part.type === 'thought' ? summary(part.summary) : '').filter(Boolean).join('\n\n');
  if (Array.isArray(native?.parts)) return native.parts.filter(part => part.thought).map(part => text(part.text)).join('');
  return text(native?.reasoning_content) || text(native?.reasoning);
}
