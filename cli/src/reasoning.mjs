export function joinReasoningParts(parts) {
  return parts.reduce((result, part) => result + reasoningSeparator(result, part) + part, '');
}
export function reasoningSeparator(previous, next) {
  if (!previous || !next || /\s$/.test(previous) || /^\s/.test(next)) return '';
  if (/\*\*\s*$/.test(previous) && /^\s*\*\*/.test(next)) return '\n\n';
  if (/[.!?:]$/.test(previous.trimEnd()) || /^(?:[-*] |\d+[.)] )/.test(next)) return '\n';
  return ' ';
}
export function reasoningText(native) {
  const text = value => typeof value === 'string' ? value : '';
  const summary = value => joinReasoningParts((Array.isArray(value) ? value : value ? [value] : []).map(part => typeof part === 'string' ? part : text(part?.text)).filter(Boolean));
  if (Array.isArray(native)) return joinReasoningParts(native.map(part => part.type === 'thinking' ? text(part.thinking) : part.type === 'reasoning' ? summary(part.summary) || summary((part.content || []).filter(item => item.type === 'reasoning_text')) : part.type === 'thought' ? summary(part.summary) : '').filter(Boolean));
  if (Array.isArray(native?.parts)) return native.parts.filter(part => part.thought).map(part => text(part.text)).join('');
  return text(native?.reasoning_content) || text(native?.reasoning);
}
