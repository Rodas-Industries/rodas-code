import { emitKeypressEvents } from 'node:readline';
import { PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
const readers = new WeakMap();
export const hasKeyReader = input => (readers.get(input) || 0) > 0;


export function listenKeys(input, listener, { platform = process.platform, escapeTimeout = 100 } = {}) {
  readers.set(input, (readers.get(input) || 0) + 1);
  const decoder = new PassThrough();
  const utf8 = new StringDecoder('utf8');
  emitKeypressEvents(decoder);
  let pending = '', timer, bracketed = false;
  const dispatch = (text, key = {}) => {
    if (key.name === 'paste-start') bracketed = true;
    if (key.name === 'paste-end') bracketed = false;
    if (bracketed) key = { ...key, pasted: true };

    if (platform === 'win32' && key.sequence === '\x08' && !key.meta) key = { ...key, name: 'backspace', ctrl: true };
    listener(text, key);
  };
  decoder.on('keypress', dispatch);
  const sequence = raw => {
    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(raw);
    const legacyMouse = /^\x1b\[M([\s\S]{3})$/.exec(raw);
    if (mouse || legacyMouse) {
      const button = mouse ? Number(mouse[1]) : legacyMouse[1].charCodeAt(0) - 32;
      const column = mouse ? Number(mouse[2]) : legacyMouse[1].charCodeAt(1) - 32, row = mouse ? Number(mouse[3]) : legacyMouse[1].charCodeAt(2) - 32;
      if (mouse?.[4] === 'm' || !Number.isInteger(button) || button < 0 || button > 255 || column < 1 || column > 65535 || row < 1 || row > 65535) return;
      if ((button & 192) === 64 && (button & 3) < 2) dispatch(undefined, { sequence: raw, name: button & 1 ? 'wheeldown' : 'wheelup', shift: !!(button & 4), meta: !!(button & 8), ctrl: !!(button & 16), column, row });
      return;
    }
    let match = /^\x1b\[(\d+)(?:;(\d+)(?::(\d+))?)?u$/.exec(raw);
    if (!match) { const other = /^\x1b\[27;(\d+);(\d+)~$/.exec(raw); if (other) match = [raw, other[2], other[1]]; }
    if (match) {
      if (match[3] === '3') return;
      const point = Number(match[1]), modifiers = Number(match[2] || 1) - 1;
      const names = { 8: 'backspace', 9: 'tab', 13: 'return', 27: 'escape', 127: 'backspace', 57350: 'left', 57351: 'right', 57352: 'up', 57353: 'down', 57354: 'pageup', 57355: 'pagedown', 57356: 'home', 57357: 'end', 57349: 'delete' };
      const text = point <= 0x10ffff ? String.fromCodePoint(point) : '';
      dispatch(names[point] ? undefined : text, { sequence: raw, name: names[point] || text.toLowerCase(), ctrl: !!(modifiers & 4), meta: !!(modifiers & 2), shift: !!(modifiers & 1) });
    } else decoder.write(raw);
  };
  const drain = () => {
    clearTimeout(timer);
    while (pending) {
      if (pending[0] !== '\x1b') { const end = pending.indexOf('\x1b'); const size = end < 0 ? pending.length : end; decoder.write(pending.slice(0, size)); pending = pending.slice(size); continue; }
      let size = 0;
      if (pending.startsWith('\x1b[M')) { if (pending.length >= 6) size = 6; }
      else if (pending.length >= 2 && pending[1] === '[') { const final = /[\x40-\x7e]/.exec(pending.slice(2)); if (final) size = final.index + 3; }
      else if (pending.length >= 2 && pending[1] === 'O') { if (pending.length >= 3) size = 3; }
      else if (pending.length >= 2) size = 1 + [...pending.slice(1)][0].length;
      if (!size) {
        if (pending.length > 4096) { pending = ''; return; }
        timer = setTimeout(() => { const raw = pending; pending = ''; if (raw === '\x1b') dispatch(undefined, { name: 'escape', sequence: raw }); }, escapeTimeout);
        return;
      }
      const raw = pending.slice(0, size); pending = pending.slice(size); sequence(raw);
    }
  };
  const onData = data => {
    const text = typeof data === 'string' ? data : utf8.write(data);
    if (!bracketed && !pending && text.length > 1 && /[\r\n\t]/.test(text) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) {
      dispatch(text, { name: 'paste' }); return;
    }
    pending += text; drain();
  };

  input.on('data', onData); input.on('keypress', dispatch);
  let stopped = false;
  return () => { if (stopped) return; stopped = true; readers.set(input, Math.max(0, (readers.get(input) || 1) - 1)); clearTimeout(timer); input.removeListener('data', onData); input.removeListener('keypress', dispatch); decoder.destroy(); };
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function* iterateGraphemes(value) { for (const item of segmenter.segment(String(value))) yield item.segment; }
export const graphemes = value => Array.from(segmenter.segment(String(value)), item => item.segment);
const strip = value => String(value).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
export function width(value) {
  return graphemes(strip(value)).reduce((size, char) => {
    const point = char.codePointAt(0);
    if (/^[\p{Mark}\p{Control}]+$/u.test(char)) return size;
    const wide = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(char) || point >= 0x1100 &&
      (point <= 0x115f || point >= 0x2329 && point <= 0x232a || point >= 0x2e80 && point <= 0xa4cf ||
       point >= 0xac00 && point <= 0xd7a3 || point >= 0xf900 && point <= 0xfaff ||
       point >= 0xfe10 && point <= 0xfe6f || point >= 0xff01 && point <= 0xff60 || point >= 0x20000);
    return size + (wide ? 2 : 1);
  }, 0);
}
export function clip(value, columns) {
  if (columns < 1) return '';
  if (width(value) <= columns) return String(value);
  let result = '', size = 0;
  for (const char of graphemes(strip(value))) { const next = width(char); if (size + next > columns - 1) break; result += char; size += next; }
  return result + '…';
}


export class LiveRegion {
  constructor(output) { this.output = output; this.row = 0; this.drawn = false; }
  clear() {
    this.frame = undefined;
    if (!this.drawn) return;
    this.output.write(`\r${this.row ? `\x1b[${this.row}A` : ''}\x1b[J`);
    this.row = 0; this.drawn = false;
  }
  draw(lines, cursor) {
    const limit = Math.max(8, (this.output.columns || 80) - 1);
    const visible = lines.map(line => clip(line, limit));
    const frame = JSON.stringify([limit, visible, cursor]);
    if (this.drawn && frame === this.frame) return;
    let output = this.drawn ? `\r${this.row ? `\x1b[${this.row}A` : ''}\x1b[J` : '';
    output += visible.join('\n');
    this.row = visible.length - 1; this.drawn = true;
    if (cursor) {
      const target = Math.max(0, Math.min(cursor.row, this.row));
      output += `\r${this.row > target ? `\x1b[${this.row - target}A` : ''}${cursor.column ? `\x1b[${Math.min(limit, cursor.column)}C` : ''}`;
      this.row = target;
    }
    this.frame = frame; this.output.write(output);
  }
}

export function readKeys(ui, { render, keypress, commit = () => {}, bracketedPaste = false, onReady }) {
  if (!ui.input.isTTY || typeof ui.input.setRawMode !== 'function') throw new Error('An interactive terminal is required.');
  const wasRaw = !!ui.input.isRaw, wasPaused = ui.input.isPaused() || ui.input.readableFlowing !== true;
  const region = ui.screen?.active ? ui.screen.region() : new LiveRegion(ui.output);
  return new Promise((resolve, reject) => {
    let finished = false, scheduled;
    const redraw = () => { if (!finished) { try { const frame = render(); region.draw(frame.lines, frame.cursor, frame.leading); } catch (error) { finish(null, error); } } };
    const schedule = () => { if (!scheduled && !finished) scheduled = setImmediate(() => { scheduled = null; redraw(); }); };
    const finish = (result, error) => {
      if (finished) return; finished = true;
      if (scheduled) clearImmediate(scheduled);
      if (ui.inputControls?.schedule === schedule) ui.inputControls = undefined;
      stopKeys(); ui.input.removeListener('end', onEnd); ui.input.removeListener('error', onError);
      ui.output.removeListener('resize', schedule);
      region.clear();
      if (bracketedPaste) ui.output.write('\x1b[?2004l');
      ui.input.setRawMode(wasRaw); if (wasPaused && !ui.terminalOwned) ui.input.pause();
      if (error) reject(error); else { try { commit(result); resolve(result); } catch (failure) { reject(failure); } }
    };
    const onEnd = () => finish(null), onError = error => finish(null, error);
    let clipboardPending = false;
    const onKey = (text, key = {}) => {
      if (finished) return;
      if (bracketedPaste && !key.pasted && key.ctrl && key.name === 'v') {
        if (clipboardPending) return;
        clipboardPending = true;
        Promise.resolve().then(() => ui.readClipboard()).then(text => {
          if (!finished) onKey(text, { name: 'paste' });
        }).catch(error => { if (!finished) ui.error(error.message); }).finally(() => { clipboardPending = false; schedule(); });
        return;
      }
      if (clipboardPending && ['return', 'enter', 'tab'].includes(key.name)) return;
      try { keypress(text, key, finish); schedule(); } catch (error) { finish(null, error); }
    };
    const stopKeys = listenKeys(ui.input, onKey); ui.input.once('end', onEnd); ui.input.once('error', onError);
    ui.output.on('resize', schedule);
    ui.input.setRawMode(true); ui.input.resume();
    if (bracketedPaste) ui.output.write('\x1b[?2004h');
    redraw();
    if (!finished) { try { ui.inputControls = { schedule }; onReady?.({ finish, clear: () => region.clear(), redraw, schedule }); } catch (error) { finish(null, error); } }
  });
}
