import { listenKeys, hasKeyReader } from './terminal.mjs';
import { VERSION } from './config.mjs';
import { select, compose } from './input.mjs';
import { TaskInput } from './task-input.mjs';
import { TranscriptPanel, visibleHistory, toolBatchStarts } from './transcript.mjs';
import { changePreview } from './changes.mjs';
import { THEMES, markdown, panel, formatDuration, workSummary } from './presentation.mjs';
import { TerminalScreen } from './screen.mjs';
import { ownTerminalTitle } from './terminal-title.mjs';
import { readClipboard } from './clipboard.mjs';

export const clean = value => String(value).replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-_])/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
export class UI {
  constructor({ input = process.stdin, output = process.stderr.isTTY || !process.stdout.isTTY ? process.stderr : process.stdout, color = output.isTTY && !process.env.NO_COLOR } = {}) {
    this.input = input; this.output = output; this.color = color; this.busy = false;
  }
  c(code, text) { const theme = THEMES[this.theme || 'aurora'] || THEMES.aurora; const selected = code === '36' ? theme.accent : code === '1;36' ? theme.bright : code === '2;36' ? theme.border : code; return this.color && this.theme !== 'plain' && selected ? `\x1b[${selected}m${text}\x1b[0m` : text; }
  format(text) { return markdown(clean(text), this); }
  readClipboard() { return readClipboard(); }
  writeOutput(text) { if (this.screen?.active) this.screen.write(text); else this.output.write(text); }
  write(text) { if (this.taskInput) this.taskInput.write(text); else this.writeOutput(text); }
  line(text = '') { this.write(text + '\n'); }
  muted(text) { return this.c('90', text); }
  info(text) { this.line(`  ${this.muted(clean(text))}`); }
  error(text) { this.line(`  ${this.c('31', '×')} ${clean(text)}`); }
  clearScreen() { if (this.screen?.active) this.screen.clear(); else if (this.output.isTTY) this.output.write('\x1b[2J\x1b[3J\x1b[H'); }
  startScreen() { if (this.output.isTTY && !this.screen?.active) this.screen = new TerminalScreen(this); }
  closeScreen() { this.screen?.close(); }
  viewportRows() { return this.screen?.active ? this.screen.height : (this.output.rows || 24); }
  banner(profile, cwd, mode) {
    this.line();
    for (const line of panel(this, '◆ RODAS  /  v' + VERSION, [this.c('1', clean(profile.model || 'Choose a model')) + this.muted('  ·  ' + clean(profile.name) + ' / ' + profile.protocol), this.muted(clean(cwd)), '', this.c('36', '● Ready') + this.muted('  ·  ' + mode + ' permissions'), this.muted(clean(profile.baseUrl))])) this.line(line);
    this.info('Build · investigate · review   /help commands   /theme appearance');
    this.line();
  }
  enterTerminal({ onInterrupt = () => {} } = {}) {
    if (!this.input.isTTY || typeof this.input.setRawMode !== 'function') return () => {};
    const raw = !!this.input.isRaw, paused = this.input.isPaused() || this.input.readableFlowing !== true;
    this.terminalOwned = true; this.input.setRawMode(true);
    const restoreTitle = ownTerminalTitle({ input: this.input, output: this.output });
    const idle = data => { if (!hasKeyReader(this.input) && data.includes(typeof data === 'string' ? '\x03' : 3)) onInterrupt(); };
    this.input.on('data', idle); this.input.resume();
    return () => { restoreTitle(); this.terminalOwned = false; this.input.removeListener('data', idle); this.input.setRawMode(raw); if (paused) this.input.pause(); };
  }
  async question(prompt, { secret = false } = {}) {
    if (!this.input.isTTY) throw new Error('An interactive terminal is required. Use flags or environment variables for non-interactive runs.');
    this.info(prompt.trim());
    return compose(this, { masked: secret, multiline: false, history: false, status: secret ? 'Paste your key · Enter save · Ctrl+C cancel' : 'Enter confirm · Ctrl+C cancel' });
  }
  secret(prompt) { return this.question(prompt, { secret: true }); }
  prompt() { const initial = this.draft || ''; this.draft = ''; return compose(this, { initial, complete: line => this.complete?.(line) || [], status: () => this.status?.() || '' }); }
  startTaskInput(options) { this.stopSpinner(); this.taskInput = new TaskInput(this, options); return this.taskInput; }
  setTranscript(source) { this.sessionSource = source; this.transcript = new TranscriptPanel(this, source); }
  restoreConversation(session) {
    this.screen?.clear();
    if (this.taskInput) { this.taskInput.response = ''; this.taskInput.reasoning = ''; this.taskInput.pending = ''; this.taskInput.cards = []; }
    if (this.transcript) { this.transcript.resetResponse(); this.transcript.expanded = false; this.transcript.offset = null; }
    const history = visibleHistory(session);
    this.history = [...new Set(history.filter(turn => turn.role === 'user' && turn.text?.trim()).map(turn => turn.text).reverse())].slice(0, 100);
    this.line();
    if (!history.length) this.info('No saved messages in this conversation.');
    const batches = toolBatchStarts(history);
    for (const [index, turn] of history.entries()) {
      if (batches.has(index)) this.info('Tool batch · ' + batches.get(index) + ' calls · Ctrl+T details');
      if (turn.role === 'tool') {
        this.line('  ' + this.c('36', '◇') + ' ' + this.c('1', clean(turn.name || 'Tool')) + ' · ' + this.c(turn.isError ? '31' : '32', turn.isError ? '×' : '✓'));
        this.info(clean(turn.text || '').split('\n')[0].slice(0, 160));
        if (turn.change) this.fileChange(turn.change);
      } else if (turn.text) {
        this.line('  ' + this.c('1;36', turn.role === 'user' ? '› You' : '◆ Rodas'));
        this.line(this.format(turn.text));
      } else continue;
      this.line();
    }
    if (session.run?.status === 'complete') {
      const started = Date.parse(session.run.startedAt), finished = Date.parse(session.run.finishedAt);
      if (Number.isFinite(started) && Number.isFinite(finished) && finished >= started) { this.info(workSummary(finished - started, finished)); this.line(); }
    }
    if (history.length) this.info('Conversation restored · Ctrl+T for expanded tool output & file changes');
  }
  modelText(text) { if (this.taskInput) this.taskInput.modelText(text); else this.write(clean(text)); }
  thinkingText(text) { if (this.taskInput) this.taskInput.thinkingText(text); else { this.transcript?.appendThinking(text); this.startSpinner('Thinking'); } }
  beginResponse() { this.taskInput?.beginResponse(); }
  markResponse() { if (this.screen?.active) { this.screen.activityLineIndex = this.screen.lines.length - 1; this.screen.cache = undefined; this.screen.schedule(); } }
  finishResponse() { this.taskInput?.finishResponse(); }
  fileChange(change) {
    const title = `${change.path}  +${change.added} -${change.removed}`, lines = changePreview(change, 8);
    if (this.taskInput) this.taskInput.card(title, lines);
    else { this.line('  ' + this.c('1;36', '◇ ' + clean(title))); for (const line of lines) this.line('    ' + this.c(line.startsWith('+') ? '32' : line.startsWith('-') ? '31' : '90', clean(line))); }
  }
  detail(title, text) { this.transcript?.note(title, text); if (this.taskInput) this.taskInput.card(title, String(text).split('\n').slice(0, 3)); else this.line(text); }
  select(title, choices, options) { return select(this, title, choices, options); }
  multiselect(title, choices, options) { return select(this, title, choices, { ...options, multiple: true }); }
  async approve(kind, summary) {
    this.line();
    this.line(`  ${this.c('33', '◆ Permission required')} ${this.muted('· ' + kind)}`);
    this.line(clean(summary));
    if (this.output.isTTY) {
      const choice = await this.select('Allow this action?', [
        { value: 'deny', label: 'Deny', description: 'Let the agent know this action was declined' },
        { value: 'allow', label: 'Allow once', description: 'Approve only this action' },
      ], { initial: 'deny' });
      return choice === null ? null : choice === 'allow';
    }
    const answer = await this.question(`  Allow once? ${this.muted('[y/N]')} `);
    if (answer === null) return null;
    return /^y(es)?$/i.test(answer?.trim() || '');
  }
  tool(name, detail) { if (this.batch && this.taskInput) return; this.toolStarted = Date.now(); if (this.taskInput) { this.taskInput.card(name, detail ? [clean(detail).slice(0, 160)] : []); return; } this.line(`  ${this.c('36', '◇')} ${this.c('1', clean(name))}${detail ? '  ' + this.muted(clean(detail).slice(0, 160)) : ''}`); }
  result(ok, detail) {
    if (this.batch && this.taskInput) return;
    const elapsed = this.toolStarted ? ' · ' + formatDuration(Date.now() - this.toolStarted, { precise: true }) : '';
    if (this.taskInput) { const card = this.taskInput.cards.at(-1); if (card) { card.title += ` · ${ok ? '✓' : '×'}${elapsed}`; card.lines.push(clean(detail).slice(0, 160)); this.taskInput.controls?.schedule(); } this.toolStarted = null; return; }
    this.line(`  ${this.muted('└')} ${this.c(ok ? '32' : '31', ok ? '✓' : '×')} ${this.muted(clean(detail).slice(0, 160) + elapsed)}`); this.toolStarted = null;
  }
  toolBatch(batch) {
    this.batch = batch?.total > 1 ? batch : null;
    if (!this.batch) return;
    if (!this.taskInput) { if (batch.index === 0) this.info('Tool batch · ' + batch.total + ' calls'); return; }
    if (batch.index === 0 || this.batchCard?.id !== batch.id || !this.taskInput.cards.includes(this.batchCard)) {
      this.taskInput.card('Tool batch · 0/' + batch.total + ' complete · Ctrl+T details');
      this.batchCard = this.taskInput.cards.at(-1); this.batchCard.id = batch.id;
    }
  }
  toolBatchResult(call, result, batch) {
    if (!batch || batch.total < 2 || !this.batchCard || !this.taskInput) return;
    const card = this.batchCard;
    const completed = batch.index + 1;
    card.title = 'Tool batch · ' + completed + '/' + batch.total + ' complete · Ctrl+T details';
    card.lines.push((result.isError ? '× ' : '✓ ') + clean(call.name) + ' · ' + clean(result.text || '').split('\n')[0].slice(0, 100));
    card.lines = card.lines.slice(-3);
    this.taskInput.controls?.schedule();
    if (completed === batch.total) { this.batch = null; this.batchCard = null; }
  }
  startSpinner(label = 'Thinking') {
    if (this.taskInput) { this.taskInput.activity(label); return; }
    if (!this.output.isTTY || this.spinner || this.screen?.active) return;
    let index = 0; const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
    const started = Date.now();
    this.spinner = setInterval(() => this.output.write(`\r  ${this.c('36', frames[index++ % frames.length])} ${this.muted(label)} ${this.muted(formatDuration(Date.now() - started) + ' · Esc stop')}\x1b[K`), 80);
    this.spinner.unref();
  }
  stopSpinner() { this.taskInput?.activity(''); if (this.spinner) { clearInterval(this.spinner); this.spinner = null; this.output.write('\r\x1b[K'); } }
  watchCancel(controller) {
    if (!this.input.isTTY) return () => {};
    const wasRaw = !!this.input.isRaw;
    this.input.setRawMode(true); this.input.resume();
    const listener = (_, key) => { if (key?.name === 'escape') controller.abort(new Error('Cancelled')); };
    const stopKeys = listenKeys(this.input, listener);
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      stopKeys(); this.input.setRawMode(wasRaw); if (!this.terminalOwned) this.input.pause();
    };
  }
}
