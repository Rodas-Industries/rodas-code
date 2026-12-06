import { compose } from './input.mjs';
import { clean } from './ui.mjs';
import { clip } from './terminal.mjs';
import { wrapText } from './transcript.mjs';
import { activityRows, formatDuration } from './presentation.mjs';


export class TaskInput {
  constructor(ui, { controller, onSubmit, messages = () => [] }) {
    this.ui = ui; this.controller = controller; this.onSubmit = onSubmit; this.messages = messages;
    this.draft = ui.draft || ''; ui.draft = ''; this.pending = ''; this.cards = []; this.response = ''; this.reasoning = ''; this.label = 'Waiting for provider'; this.started = Date.now(); this.frame = 0;
    this.resume();
  }
  responseLabel() {
    const session = this.ui.sessionSource?.() || {};
    return clean([session.model || 'Assistant', session.profile].filter(Boolean).join(' · ')).replace(/\s+/g, ' ');
  }
  elapsedLabel() {
    const run = this.ui.sessionSource?.()?.run;
    const started = run?.status === 'running' ? Date.parse(run.startedAt) : NaN;
    return formatDuration(Date.now() - (Number.isFinite(started) ? Math.min(this.started, started) : this.started));
  }
  indicator() { return ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'][this.frame % 10]; }
  leadingLines({ available }) {
    if (!available) return [];
    const columns = Math.max(12, (this.ui.output.columns || 80) - 1);
    const cardLines = this.cards.slice(-3).flatMap(card => [this.ui.c('1;36', '  ◇ ' + clip(card.title, columns - 5)), ...card.lines.map(line => this.paintLine(line))]);
    const cardLimit = Math.min(6, Math.max(0, available - 6));
    const lines = cardLimit ? cardLines.slice(-cardLimit) : [];
    const responseLines = wrapText(this.response, columns - 4, 4);
    lines.push(this.ui.c('36', '  ' + this.indicator()) + ' ' + this.ui.muted(clip(this.responseLabel() + ' · ' + (this.label || 'Writing response'), columns - 4)));
    if (this.reasoning && !this.response && this.label === 'Thinking' && this.ui.showThinking !== false) {
      const thoughts = wrapText(this.reasoning.slice(-2000), Math.max(8, columns - 4));
      lines.push(this.ui.muted('    Thinking · Ctrl+T to expand'), ...thoughts.slice(-2).map(line => this.ui.muted('    ' + line)));
    }
    if (this.response) {
      lines.push(...responseLines.slice(0, 3).map(line => '    ' + line));
      if (responseLines.length > 3) lines.push(this.ui.muted('    … more text · Ctrl+T to expand'));
    } else if (!this.reasoning) lines.push(this.ui.muted(clip('    ' + (this.label === 'Waiting for provider' ? 'Waiting for the first token…' : (this.label || 'Working') + '…'), columns)));
    if (this.pending) lines.push(...wrapText(this.pending, columns).slice(-2));
    const queued = this.messages();
    const limit = Math.max(1, Math.min(3, (this.ui.viewportRows?.() ?? (this.ui.output.rows || 24)) - 10));
    const queueLines = activityRows(this.ui.sessionSource?.() || {}).slice(0, 3).map(line => this.ui.c('36', clip('  ' + line, columns)));
    queued.slice(0, limit).forEach((item, index) => queueLines.push(this.ui.muted(clip(`  ${index + 1}. ${item.timing === 'steer' ? 'Next tool boundary' : 'After task'} · ${clean(item.text).replace(/\s+/g, ' ')}`, columns))));
    if (queued.length > limit) queueLines.push(this.ui.muted(`  +${queued.length - limit} more queued`));
    const room = Math.max(0, available - queueLines.length);
    const visible = room ? lines.slice(-room) : [];
    visible.push(...queueLines.slice(0, available));
    return visible;
  }
  resume() {
    if (this.closed || this.controls || this.controller.signal.aborted) return;
    this.promise = compose(this.ui, {
      initial: this.draft, echo: false, indicator: () => this.indicator(),
      complete: line => this.ui.runningComplete?.(line) || [],
      status: () => `${this.label || 'Responding'} · ${this.elapsedLabel()} · ${this.ui.status?.() || ''}`,
      hint: 'Enter steer · Tab queue · Shift+Tab mode · Ctrl+T transcript · Esc stop · /exit detach',
      leadingLines: options => this.leadingLines(options),
      onSubmit: (text, timing) => this.onSubmit(text, timing),
      onEscape: () => this.controller.abort(new Error('Cancelled')),
      onReady: controls => { this.controls = controls; },
    });
    const active = this.controls;
    this.promise.then(() => { if (this.controls === active && !this.closed) this.controller.abort(new Error('Input closed')); }, error => { this.failure = error; this.controller.abort(error); });
    this.timer = setInterval(() => { this.frame++; this.controls?.schedule(); }, 100); this.timer.unref();
  }
  pause() {
    clearInterval(this.timer);
    if (this.controls) {
      const controls = this.controls; this.draft = controls.value(); this.controls = undefined; controls.finish(null);
    }
    if (this.pending) { this.ui.writeOutput(this.pending + '\n'); this.pending = ''; }
  }
  close() { this.closed = true; this.pause(); this.ui.draft = this.draft; if (this.ui.transcript) this.ui.transcript.expanded = false; if (this.ui.taskInput === this) this.ui.taskInput = undefined; }
  paintLine(line) { const text = clip(clean(line), Math.max(4, (this.ui.output.columns || 80) - 5)); return '    ' + (text.startsWith('+') ? this.ui.c('32', text) : text.startsWith('-') ? this.ui.c('31', text) : text.startsWith('@@') ? this.ui.c('36', text) : this.ui.muted(text)); }
  card(title, lines = []) { this.cards.push({ title: clean(title), lines }); if (this.cards.length > 6) this.cards.shift(); this.controls?.schedule(); }
  modelText(text) { if (text) { this.reasoning = ''; this.activity('Writing response'); } this.response += clean(text); this.ui.transcript?.append(text); this.controls?.schedule(); }
  beginResponse() { this.finishResponse(); this.reasoning = ''; this.ui.transcript?.beginResponse(); }
  thinkingText(text) { if (!this.response) { this.reasoning = (this.reasoning + clean(text)).slice(-12000); this.activity('Thinking'); } this.ui.transcript?.appendThinking(text); this.controls?.schedule(); }
  finishResponse() {
    if (!this.response) return;
    const answer = this.response; this.response = '';
    this.writeResponse(answer); this.controls?.schedule();
  }
  writeResponse(answer) {
    if (!answer) return;
    this.ui.writeOutput(this.ui.muted('    ' + this.responseLabel()) + '\n\n' + (this.ui.format ? this.ui.format(answer) : answer) + (answer.endsWith('\n') ? '' : '\n'));
  }
  flushSummary() {
    this.reasoning = '';
    this.controls?.clear();
    const answer = this.response; this.response = '';
    const latest = this.cards.slice(-3);
    for (const card of latest) this.ui.writeOutput('  ' + this.ui.c('1;36', '◇ ' + card.title) + '\n' + card.lines.slice(0, 8).map(line => this.paintLine(line)).join('\n') + (card.lines.length ? '\n' : ''));
    if (latest.length) this.ui.writeOutput(this.ui.muted('  Ctrl+T to view the full transcript') + '\n');
    this.cards = [];
    this.writeResponse(answer);
  }
  activity(label) { if (label !== this.label) { this.label = label; this.controls?.schedule(); } }
  write(text) {
    if (!this.controls) { this.ui.writeOutput(text); return; }
    this.controls.clear();
    const combined = this.pending + text, end = combined.lastIndexOf('\n');
    if (end >= 0) this.ui.writeOutput(combined.slice(0, end + 1));
    this.pending = combined.slice(end + 1); this.controls.schedule();
  }
}
