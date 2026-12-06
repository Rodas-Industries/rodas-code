import { clip, width, iterateGraphemes } from './terminal.mjs';


export class TerminalScreen {
  constructor(ui) {
    this.ui = ui; this.output = ui.output; this.active = true; this.lines = []; this.partial = ''; this.offset = 0;
    this.resize = () => { this.cache = undefined; this.frame = undefined; this.schedule(); };
    this.output.on('resize', this.resize);
    this.output.write('\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[H');
    this.schedule();
  }
  get headerHeight() { const rows = this.output.rows || 24; return rows < 8 ? 1 : Math.min(this.ui.screenHeader?.().length || 3, Math.max(1, rows - 5)); }
  get height() { return Math.max(1, (this.output.rows || 24) - this.headerHeight); }
  get text() { return [...this.lines, this.partial].join('\n'); }
  region() { return new ScreenRegion(this); }
  write(text) {
    const safe = String(text).replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '').replace(/\x1b\[[0-?]*[ -/]*([@-~])/g, (code, final) => final === 'm' ? code : '').replace(/\x1b(?!\[[0-9;:]*m)[^\x1b]?/g, '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f-\x9f]/g, '');
    const parts = (this.partial + safe).split('\n'); this.partial = parts.pop(); this.lines.push(...parts);
    this.cache = undefined; this.schedule();
  }
  clear() { this.lines = []; this.partial = ''; this.offset = 0; this.anchorEnd = undefined; this.activityLineIndex = undefined; this.cache = undefined; this.frame = undefined; this.schedule(); }
  setPrompt(prompt) { this.prompt = prompt; this.schedule(); }
  scrollBy(rows) {
    const content = this.content(Math.max(1, (this.output.columns || 80) - 1));
    const available = Math.max(1, this.height - Math.min(this.prompt?.lines.length || 0, this.height));
    this.maxOffset = Math.max(0, content.length - available);
    const current = this.anchorEnd === undefined ? this.offset : content.length - this.anchorEnd;
    this.offset = Math.max(0, Math.min(this.maxOffset, current + rows));
    this.anchorEnd = this.offset ? content.length - this.offset : undefined;
    this.schedule();
  }
  schedule() { if (this.active && !this.scheduled) this.scheduled = setImmediate(() => { this.scheduled = undefined; this.draw(); }); }
  content(columns) { return [...this.wrapped(columns), ...(this.prompt?.leading || []).map(line => clip(line, columns))]; }
  wrapped(columns) {
    if (this.cache?.columns === columns) return this.cache.lines;
    const lines = []; let activityRow;
    for (const [index, line] of [...this.lines, ...(this.partial ? [this.partial] : [])].entries()) {
      if (index === this.activityLineIndex) activityRow = lines.length;
      lines.push(...wrapStyled(line, columns));
    }
    this.cache = { columns, lines, activityRow }; return lines;
  }
  draw() {
    if (!this.active) return;
    const columns = Math.max(1, (this.output.columns || 80) - 1), rows = Math.max(1, this.output.rows || 24);
    const header = (this.ui.screenHeader?.() || ['RODAS']).slice(0, this.headerHeight).map(line => clip(line, columns));
    while (header.length < this.headerHeight) header.push('');
    const prompt = this.prompt, promptLines = (prompt?.lines || []).map(line => clip(line, columns)).slice(0, this.height);
    const available = Math.max(0, this.height - promptLines.length), content = this.content(columns);
    this.maxOffset = Math.max(0, content.length - Math.max(1, available));
    this.offset = Math.max(0, Math.min(this.anchorEnd === undefined ? this.offset : content.length - this.anchorEnd, this.maxOffset));
    this.anchorEnd = this.offset ? content.length - this.offset : undefined;
    const end = Math.max(0, content.length - this.offset), start = Math.max(0, end - available);
    const body = available ? content.slice(start, end) : [];
    const activityRow = this.cache?.activityRow, task = this.ui.taskInput;
    if (task && activityRow !== undefined && activityRow >= start && activityRow < end && available) body[activityRow - start] = clip('  ' + this.ui.c('36', task.indicator()) + ' ' + this.ui.c('1', 'Rodas') + this.ui.muted(' · ' + (task.label || 'Writing response')), columns);
    while (body.length < available) body.push('');
    if (this.offset && header.length > 1) header[header.length - 1] = this.ui.muted(clip('  ↑ Earlier output · Wheel/PgUp/PgDn · End latest', columns));
    const lines = [...header, ...body, ...promptLines].slice(0, rows);
    while (lines.length < rows) lines.push('');
    const cursor = { row: prompt ? header.length + available + Math.min(prompt.cursor?.row || 0, promptLines.length - 1) : Math.min(rows - 1, header.length + Math.max(0, body.length - 1)), column: Math.min(columns - 1, prompt?.cursor?.column || 0) };
    cursor.row = Math.max(0, Math.min(rows - 1, cursor.row)); cursor.column = Math.max(0, cursor.column);
    const frame = JSON.stringify([columns, lines, cursor]); if (frame === this.frame) return;
    this.frame = frame;
    this.output.write('\x1b[?25l\x1b[H' + lines.map(line => line + '\x1b[0m\x1b[K').join('\r\n') + '\x1b[' + (cursor.row + 1) + ';' + (cursor.column + 1) + 'H\x1b[?25h');
  }
  close() {
    if (!this.active) return; this.active = false;
    if (this.scheduled) clearImmediate(this.scheduled);
    this.output.removeListener('resize', this.resize);
    this.output.write('\x1b[?1006l\x1b[?1000l\x1b[0m\x1b[?25h\x1b[?1049l');
  }
}

function wrapStyled(text, columns) {
  const rows = []; let line = '', size = 0, style = '';
  for (const token of text.split(/(\x1b\[[0-?]*[ -/]*m)/g)) {
    if (token.startsWith('\x1b[')) { line += token; style = token === '\x1b[0m' ? '' : style + token; continue; }
    for (const char of iterateGraphemes(token.replace(/\t/g, '    '))) {
      const next = width(char);
      if (size && size + next > columns) { rows.push(line + (style ? '\x1b[0m' : '')); line = style; size = 0; }
      line += char; size += next;
    }
  }
  rows.push(line); return rows;
}

export class ScreenRegion {
  constructor(screen) { this.screen = screen; }
  draw(lines, cursor, leading = 0) { this.screen.setPrompt({ lines: lines.slice(leading), leading: lines.slice(0, leading), cursor: cursor && { ...cursor, row: cursor.row - leading } }); }
  clear() { this.screen.setPrompt(undefined); }
}
