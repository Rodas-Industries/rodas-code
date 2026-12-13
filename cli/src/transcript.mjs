import { clean } from './ui.mjs';
import { iterateGraphemes, width, clip } from './terminal.mjs';
import { reasoningText } from './reasoning.mjs';

export function wrapText(text, columns, maxLines = Infinity) {
  const result = []; columns = Math.max(1, columns);
  for (const logical of clean(text).replace(/\r\n?/g, '\n').split('\n')) {
    let line = '', size = 0;
    for (const char of iterateGraphemes(logical)) { const next = width(char); if (size && size + next > columns) { result.push(line); if (result.length >= maxLines) return result; line = ''; size = 0; } line += char; size += next; }
    result.push(line);
    if (result.length >= maxLines) return result;
  }
  return result;
}
function nativeCalls(native) {
  if (Array.isArray(native)) return native.filter(item => ['function_call', 'tool_use'].includes(item.type)).map(item => ({ name: item.name, arguments: item.input ?? item.arguments }));
  return (native?.tool_calls || []).map(item => ({ name: item.function?.name, arguments: item.function?.arguments }));
}
export function visibleHistory(session) {
  return [...(session.compactions || []).flatMap(item => item.history || []), ...(session.history || [])].filter(turn => !turn.compacted);
}
export function toolBatchStarts(history = []) {
  const starts = new Map();
  for (let index = 0; index < history.length; index++) {
    if (history[index].role !== 'tool') continue;
    const start = index;
    while (history[index + 1]?.role === 'tool') index++;
    if (index > start) starts.set(start, index - start + 1);
  }
  return starts;
}
export function transcriptText(session, { thinking = true } = {}) {
  const history = visibleHistory(session);
  const batches = toolBatchStarts(history);
  const lines = [];
  for (const [index, turn] of history.entries()) {
    if (batches.has(index)) lines.push('◇ Tool batch · ' + batches.get(index) + ' calls');
    if (turn.interruptedResponse) {
      lines.push('◇ Interrupted response saved', turn.interruptedResponse.text || '(No response text)');
      if (thinking && turn.interruptedResponse.thinking) lines.push('Thinking', turn.interruptedResponse.thinking);
      lines.push(turn.interruptedResponse.reason || '', '');
      continue;
    }
    lines.push(turn.role === 'user' ? '› You' : turn.role === 'assistant' ? '◆ Rodas' : `◇ ${turn.name || 'Tool'}${turn.isError ? ' · error' : ''}`);
    if (thinking && turn.role === 'assistant') { const thought = reasoningText(turn.native); if (thought) lines.push('Thinking', thought, ''); }
    if (turn.text) lines.push(turn.text);
    if (turn.role === 'assistant') for (const call of nativeCalls(turn.native)) lines.push(`${call.name} ${typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments)}`);
    if (turn.change) lines.push(`${turn.change.path} · +${turn.change.added} -${turn.change.removed}`, turn.change.diff);
    lines.push('');
  }
  for (const child of session.subagents || []) {
    lines.push('◉ Subagent ' + child.name + ' · ' + child.status, child.task, '');
    if (child.history?.length) lines.push(transcriptText({ history: child.history }, { thinking }));
    if (child.report || child.error) lines.push(child.report || child.error, '');
  }
  return lines.join('\n');
}
export class TranscriptPanel {
  constructor(ui, source = () => ({ history: [] })) { this.ui = ui; this.source = source; this.expanded = false; this.offset = null; this.notes = []; this.resetResponse(); }
  resetResponse() { this.live = undefined; this.cache = undefined; }
  beginResponse() { const session = this.source(); this.live = { text: '', thinking: '', id: session.id, start: session.history?.length || 0 }; }
  append(text) { if (!this.live) this.beginResponse(); this.live.text += clean(text); }
  appendThinking(text) { if (!this.live) this.beginResponse(); this.live.thinking += clean(text); }
  syncSession() { const id = this.source().id; if (this.sessionId !== id) { this.notes = []; this.cache = undefined; this.sessionId = id; } }
  note(title, text) { this.syncSession(); this.notes.push({ title, text: String(text) }); if (this.notes.length > 100) this.notes.shift(); this.cache = undefined; }
  toggle() { this.expanded = !this.expanded; this.offset = null; }
  key(key) {
    if (!this.expanded) return false;
    if (key.name === 'escape' || key.ctrl && ['t', 'c'].includes(key.name)) { this.expanded = false; return true; }
    const height = Math.max(1, (this.ui.viewportRows?.() ?? (this.ui.output.rows || 24)) - 4), total = this.lines().length, end = Math.max(0, total - height);
    const current = this.offset ?? end;
    if (key.name === 'wheelup') this.offset = Math.max(0, current - 3);
    if (key.name === 'wheeldown') this.offset = Math.min(end, current + 3);
    if (['up', 'pageup'].includes(key.name)) this.offset = Math.max(0, current - (key.name === 'pageup' ? height : 1));
    if (['down', 'pagedown'].includes(key.name)) this.offset = Math.min(end, current + (key.name === 'pagedown' ? height : 1));
    if (key.name === 'home') this.offset = 0;
    if (key.name === 'end') this.offset = null;
    return true;
  }
  lines() {
    const session = this.source(), columns = Math.max(8, (this.ui.output.columns || 80) - 5);
    this.syncSession();
    const children = (session.subagents || []).map(child => [child.id, child.status, child.history?.length, child.report, child.error].join(':')).join('|');
    const key = [session.id, session.history, session.history?.length, session.compactions?.length, columns, this.notes.length, children, this.ui.showThinking !== false];
    if (!this.cache || key.some((part, index) => part !== this.cache.key[index])) {
      const text = transcriptText(session, { thinking: this.ui.showThinking !== false });
      this.cache = { key, lines: wrapText(text || 'No conversation yet.', columns) };
    }
    const live = this.live;
    const thoughts = live?.thinking && this.ui.showThinking !== false && live.id === session.id && (session.history?.length || 0) <= live.start ? ['Thinking · current response', ...wrapText(live.thinking, columns)] : [];
    const extra = live?.text && live.id === session.id && (session.history?.length || 0) <= live.start ? ['◆ Rodas · current response', ...wrapText(live.text, columns)] : [];
    const notes = this.notes.flatMap(item => [`◇ ${item.title}`, ...wrapText(item.text, columns), '']);
    return [...this.cache.lines, ...thoughts, ...extra, ...notes];
  }
  render() {
    const columns = Math.max(12, (this.ui.output.columns || 80) - 1), height = Math.max(1, (this.ui.viewportRows?.() ?? (this.ui.output.rows || 24)) - 4), all = this.lines();
    const start = Math.max(0, Math.min(this.offset ?? Math.max(0, all.length - height), Math.max(0, all.length - height)));
    const lines = [this.ui.c('1;36', clip('  Transcript · full responses, tools & file changes', columns)), this.ui.muted('  ' + '─'.repeat(Math.max(1, columns - 3)))];
    for (const line of all.slice(start, start + height)) {
      const color = line.startsWith('+') && !line.startsWith('+++') ? '32' : line.startsWith('-') && !line.startsWith('---') ? '31' : line.startsWith('@@') ? '36' : '';
      lines.push('  ' + (color ? this.ui.c(color, line) : line));
    }
    lines.push(this.ui.muted(clip(`  Ctrl+T / Esc return · ↑↓ scroll · PgUp/PgDn · Home/End · ${start + 1}–${Math.min(all.length, start + height)}/${all.length}`, columns)));
    return { lines, cursor: { row: lines.length - 1, column: 0 } };
  }
}
