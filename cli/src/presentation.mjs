import { clip, width } from './terminal.mjs';
export function formatDuration(milliseconds, { precise = false } = {}) {
  const elapsed = Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 0;
  if (precise && elapsed < 60000) return (Math.floor(elapsed / 100) / 10).toFixed(1) + 's';
  const seconds = Math.floor(elapsed / 1000), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  if (hours) return hours + 'h ' + minutes % 60 + 'm ' + seconds % 60 + 's';
  if (minutes) return minutes + 'm ' + seconds % 60 + 's';
  return seconds + 's';
}
export function workSummary(elapsedMs, finishedAt = new Date()) {
  const time = new Date(finishedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return 'Worked for ' + formatDuration(elapsedMs) + ' · ' + time;
}
export const THEMES = { aurora: { accent: '38;5;117', bright: '1;38;5;153', border: '38;5;60' }, slate: { accent: '38;5;153', bright: '1;38;5;195', border: '38;5;240' }, ember: { accent: '38;5;215', bright: '1;38;5;223', border: '38;5;95' }, plain: { accent: '', bright: '', border: '' } };
export function markdown(text, ui) {
  let fenced = false;
  return String(text).split('\n').map(line => {
    if (/^\s*(`{3,}|~{3,})/.test(line)) { fenced = !fenced; return ui.c('36', line); }
    if (fenced) return ui.c('37', line);
    if (/^#{1,6}\s/.test(line)) return ui.c('1;36', line);
    if (/^\s*[-*]\s|^\s*\d+[.)]\s/.test(line)) return line.replace(/^(\s*(?:[-*]|\d+[.)]))/, match => ui.c('36', match));
    return line.replace(/`[^`\n]+`/g, match => ui.c('36', match)).replace(/\*\*([^*]+)\*\*/g, match => ui.c('1', match));
  }).join('\n');
}
export function panel(ui, title, rows, { maxWidth = 92 } = {}) {
  const size = Math.max(16, Math.min(maxWidth, (ui.output.columns || 80) - 4));
  const inner = size - 4;
  const border = text => ui.c('2;36', text);
  const header = clip(' ' + title + ' ', inner);
  return ['  ' + border('╭─' + header + '─'.repeat(Math.max(0, size - width(header) - 3)) + '╮'), ...rows.map(row => { const text = clip(row, inner); return '  ' + border('│ ') + text + ' '.repeat(Math.max(0, inner - width(text))) + border(' │'); }), '  ' + border('╰' + '─'.repeat(size - 2) + '╯')];
}
export function activityRows(session) {
  const rows = [];
  if (session.plan?.length) { const complete = session.plan.filter(step => step.status === 'complete').length; const active = session.plan.find(step => step.status === 'in_progress'); rows.push('Plan  ' + '━'.repeat(complete) + '─'.repeat(session.plan.length - complete) + '  ' + complete + '/' + session.plan.length + (active ? ' · ' + active.title : '')); }
  const children = (session.subagents || []).filter(child => child.status === 'running');
  if (children.length) rows.push(...children.slice(0, 3).map(child => '◉ ' + child.name + ' · ' + (child.activity || 'Working')));
  if (session.goal) rows.push('Goal · ' + session.goal.status + ' · ' + session.goal.objective);
  return rows;
}
