import { readKeys, width, clip, graphemes } from './terminal.mjs';
import { clean } from './ui.mjs';

const single = value => clean(value ?? '').replace(/\s+/g, ' ');
const PASTE_THRESHOLD = 500;
const displayUnit = text => text.length >= PASTE_THRESHOLD ? '[Pasted Content ' + Array.from(text).length + ' chars]' : text;
const maxItems = ui => Math.max(1, Math.min(8, (ui.viewportRows?.() ?? (ui.output.rows || 24)) - 7));
function windowStart(index, count, size) { return Math.max(0, Math.min(Math.max(0, count - size), index - Math.floor(size / 2))); }
function itemLine(ui, item, selected, columns) {
  const label = single(item.label || item.value), description = single(item.description || '');
  const labelLimit = description ? Math.max(10, Math.floor(columns * 0.52)) : columns - 8;
  const text = clip(label, labelLimit), remaining = columns - width(text) - 8;
  const tail = description && remaining > 6 ? '  ' + clip(description, remaining - 1) : '';
  const row = (selected ? ' › ' : '   ') + text + tail;
  return '  ' + (selected ? ui.c('1;7', row + ' '.repeat(Math.max(0, columns - 4 - width(row)))) : '   ' + text + (tail ? ui.muted(tail) : ''));
}

export function select(ui, title, choices, { initial, allowCustom = false, customLabel = 'Use this model ID', placeholder = 'Type to search', hint = '', multiple = false, checked = [] } = {}) {
  const checks = new Set(checked);
  let query = '', selected = Math.max(0, choices.findIndex(choice => choice.value === initial)), pasted = false;
  const matches = () => {
    const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const found = choices.filter(item => words.every(word => single((item.label || item.value) + ' ' + (item.description || '')).toLowerCase().includes(word)));
    if (allowCustom && query.trim() && !choices.some(item => item.value === query.trim())) found.push({ value: query.trim(), label: query.trim(), description: customLabel });
    return found;
  };
  return readKeys(ui, {
    bracketedPaste: true,
    render() {
      const items = matches(); selected = Math.max(0, Math.min(selected, items.length - 1));
      const size = maxItems(ui), start = windowStart(selected, items.length, size), columns = ui.output.columns || 80;
      const lines = ['  ' + ui.c('1', single(title)), '  ' + ui.c('36', '⌕') + ' ' + (query ? single(query) : ui.muted(placeholder)), ui.muted('  ' + '─'.repeat(Math.max(1, columns - 5)))];
      if (!items.length) lines.push(ui.muted('    No matches. Try a different search.'));
      items.slice(start, start + size).forEach((item, offset) => lines.push(itemLine(ui, multiple ? { ...item, label: (checks.has(item.value) ? '☑ ' : '☐ ') + (item.label || item.value) } : item.value === initial ? { ...item, description: 'current' + (item.description ? ' · ' + item.description : '') } : item, start + offset === selected, columns)));
      lines.push(ui.muted('  ' + '─'.repeat(Math.max(1, columns - 5))), ui.muted((multiple ? '  ↑↓ move  Space check  Enter save  Esc cancel' : '  ↑↓ move  Enter select  Esc back') + (items.length ? '  · ' + (selected + 1) + '/' + items.length : '') + (hint ? '  · ' + hint : '')));
      return { lines, cursor: { row: 1, column: Math.min(columns - 2, 4 + width(clip(query, Math.max(1, columns - 6)))) } };
    },
    keypress(text, key, finish) {
      if (key.name === 'paste') { query = (query + single(text)).slice(0, 512); selected = 0; return; }
      if (key.name === 'paste-start' || key.sequence === '\x1b[200~') { pasted = true; return; }
      if (key.name === 'paste-end' || key.sequence === '\x1b[201~') { pasted = false; return; }
      if (key.ctrl && ['c', 'd'].includes(key.name) || key.name === 'escape') return finish(null);
      const items = matches();
      if (!pasted && ['wheelup', 'wheeldown'].includes(key.name)) { selected = Math.max(0, Math.min(items.length - 1, selected + (key.name === 'wheelup' ? -3 : 3))); return; }
      if (!pasted && ['up', 'down', 'tab', 'pageup', 'pagedown', 'home', 'end'].includes(key.name)) {
        if (!items.length) return;
        const step = ['up', 'pageup'].includes(key.name) || key.name === 'tab' && key.shift ? -1 : 1;
        if (key.name === 'home') selected = 0;
        else if (key.name === 'end') selected = items.length - 1;
        else selected = (selected + step * (key.name.startsWith('page') ? maxItems(ui) : 1) + items.length) % items.length;
        return;
      }
      if (!pasted && multiple && text === ' ') { const item = items[selected]; if (item) { if (checks.has(item.value)) checks.delete(item.value); else checks.add(item.value); } return; }
      if (!pasted && ['return', 'enter'].includes(key.name)) { if (multiple) finish([...checks]); else if (items[selected]) finish(items[selected].value); return; }
      if (key.name === 'backspace' || key.ctrl && key.name === 'w') { query = key.ctrl || key.meta ? query.replace(/(?:\S+\s*|\s+)$/u, '') : graphemes(query).slice(0, -1).join(''); selected = 0; return; }
      if (key.ctrl && key.name === 'u') { query = ''; selected = 0; return; }
      if (key.ctrl || key.meta || !text || key.sequence?.startsWith('\x1b')) return;
      query = (query + single(text)).slice(0, 512); selected = 0;
    },
    commit(value) { if (value !== null) { const item = choices.find(item => item.value === value); ui.info(single(title) + ' · ' + (multiple ? value.length + ' selected' : single(item?.label || value))); } },
  });
}

export function compose(ui, { complete = () => [], status = '', indicator = '●', initial = '', masked = false, multiline = true, history = true, onSubmit, onEscape, onReady, leadingLines = () => [], hint, echo = true } = {}) {

  const pastes = ui.pasteContents ||= [];
  const units = text => {
    if (masked || !history) return graphemes(text);
    const result = []; let rest = text;
    while (rest) {
      let next = -1, block;
      for (const paste of pastes) { const index = rest.indexOf(paste); if (index >= 0 && (next < 0 || index < next || index === next && paste.length > block.length)) { next = index; block = paste; } }
      if (next < 0) { result.push(...graphemes(rest)); break; }
      result.push(...graphemes(rest.slice(0, next)), block); rest = rest.slice(next + block.length);
    }
    return result;
  };
  let chars = units(initial), cursor = chars.length, selected = 0, dismissed = false, historyIndex = -1, draft = initial, pasted = false, pasteBuffer = '', navigated = false;
  const value = () => chars.join('');
  const display = values => values.map(displayUnit).join('');
  const items = () => dismissed || pasted || chars.some(char => char.length >= PASTE_THRESHOLD) || cursor !== chars.length ? [] : complete(value());
  const set = text => { chars = units(text); cursor = chars.length; selected = 0; dismissed = false; navigated = false; };
  const insert = (text, paste = false) => {
    if (masked) text = text.replace(/\s/g, '');
    else if (!multiline) text = text.replace(/[\r\n]+/g, ' ');
    const fold = paste && history && !masked && text.length >= PASTE_THRESHOLD;
    if (fold && !pastes.includes(text)) { pastes.unshift(text); pastes.length = Math.min(pastes.length, 100); }
    if (fold || chars.some(char => char.length >= PASTE_THRESHOLD)) {
      const added = fold ? [text] : graphemes(text); chars.splice(cursor, 0, ...added); cursor += added.length;
    } else {
      const prefix = chars.slice(0, cursor).join('') + text, suffix = chars.slice(cursor).join('');
      chars = graphemes(prefix + suffix); cursor = graphemes(prefix).length;
    }
    selected = 0; dismissed = false; historyIndex = -1; navigated = false;
  };
  const remember = text => { if (history && !masked && text?.trim()) ui.history = [text, ...(ui.history || []).filter(item => item !== text)].slice(0, 100); };
  const navigate = delta => {
    if (!history || masked) return;
    const entries = ui.history || [];
    if (historyIndex < 0) draft = value();
    historyIndex = Math.max(-1, Math.min(entries.length - 1, historyIndex + delta));
    set(historyIndex < 0 ? draft : entries[historyIndex]); dismissed = true;
  };
  const vertical = delta => {
    const starts = [0]; chars.forEach((char, index) => { if (char === '\n') starts.push(index + 1); });
    const line = starts.findLastIndex(start => start <= cursor), target = line + delta;
    if (target < 0 || target >= starts.length) return;
    cursor = starts[target] + Math.min(cursor - starts[line], (starts[target + 1] ?? chars.length + 1) - starts[target] - 1);
  };
  return readKeys(ui, {
    bracketedPaste: true,
    onReady: controls => onReady?.({ ...controls, value, set }),
    render() {
      if (history && !masked && ui.transcript?.expanded) return ui.transcript.render();
      const columns = Math.max(16, ui.output.columns || 80), room = columns - 10;
      const displayValue = masked ? '*'.repeat(chars.length) : display(chars);
      const before = masked ? '*'.repeat(cursor) : display(chars.slice(0, cursor)), lineNumber = before.split('\n').length - 1;
      const visibleLines = Math.max(1, Math.min(8, (ui.viewportRows?.() ?? (ui.output.rows || 24)) - 7));
      const logical = displayValue.split('\n'), first = Math.max(0, lineNumber - visibleLines + 1), last = Math.min(logical.length, first + visibleLines);
      const cursorText = before.split('\n').at(-1);
      let left = '', offset = 0;
      for (const char of graphemes(cursorText)) { left += char; while (width(left) >= room) { const removed = graphemes(left)[0]; left = left.slice(removed.length); offset += removed.length; } }
      const planning = history && !masked && ui.taskMode?.() === 'plan';
      const label = masked ? ' API key ' : planning ? ' PLAN MODE · inspect only ' : onSubmit ? ' Message Rodas ' : ' Ask Rodas ';
      const top = columns >= 36 ? '─' + label + '─'.repeat(Math.max(0, columns - 7 - label.length)) : '─'.repeat(columns - 6);
      const lines = [ui.c(planning ? '1;33' : '2;36', '  ╭' + top + '╮')];
      logical.slice(first, last).forEach((line, index) => {
        const actual = first + index, display = actual === lineNumber ? line.slice(offset) : line;
        const text = clip(display, room);
        lines.push(ui.muted('  │ ') + (actual === 0 ? ui.c('1;36', '›') : ui.muted('·')) + ' ' + text + ' '.repeat(Math.max(0, room - width(text))) + ui.muted(' │'));
      });
      lines.push(ui.c('2;36', '  ╰' + '─'.repeat(columns - 6) + '╯'));
      const suggestions = items(); selected = Math.max(0, Math.min(selected, suggestions.length - 1));
      if (suggestions.length) {
        const size = Math.max(1, Math.min(6, maxItems(ui), (ui.viewportRows?.() ?? (ui.output.rows || 24)) - lines.length - 2)), start = windowStart(selected, suggestions.length, size);
        suggestions.slice(start, start + size).forEach((item, index) => lines.push(itemLine(ui, item, start + index === selected, columns)));
        lines.push(ui.muted('  ↑↓ choose  Tab complete  Enter run  Esc dismiss  · ' + (selected + 1) + '/' + suggestions.length));
      } else {
        lines.push('  ' + ui.c('36', single(typeof indicator === 'function' ? indicator() : indicator)) + ui.muted(' ' + (single(typeof status === 'function' ? status() : status) || 'Ready') + (pasted ? ' · pasting' : '')));
        if (history && !masked) for (const line of ui.accountHud?.(columns - 4) || []) lines.push(ui.muted('    ' + single(line)));
        if (hint) lines.push(ui.muted('  ' + hint));
        else if (history && !value()) lines.push(ui.muted('  / commands   Shift+Tab plan/edit   Wheel/PgUp/PgDn scroll'));
      }
      const leading = leadingLines({ available: Math.max(0, (ui.viewportRows?.() ?? (ui.output.rows || 24)) - lines.length - 1) });
      return { lines: [...leading, ...lines], leading: leading.length, cursor: { row: leading.length + 1 + lineNumber - first, column: 6 + width(left) } };
    },
    keypress(text, key, finish) {
      if (key.name === 'paste') {
        const content = clean(String(text).replace(/\r\n?/g, '\n'));
        if (value().length + content.length <= 100000) insert(content, true);
        else ui.error('Paste exceeds the 100,000 character draft limit.');
        return;
      }
      if (key.name === 'paste-start' || key.sequence === '\x1b[200~') { pasted = true; pasteBuffer = ''; return; }
      if (key.name === 'paste-end' || key.sequence === '\x1b[201~') { if (pasted) insert(clean(pasteBuffer.replace(/\r\n?/g, '\n')), true); pasted = false; pasteBuffer = ''; return; }

      if (pasted) { if (text && value().length + pasteBuffer.length + text.length <= 100000) pasteBuffer += text; return; }
      if (history && !masked && key.name === 'tab' && key.shift && ui.toggleTaskMode) { ui.toggleTaskMode(); return; }
      if (history && !masked && ui.transcript) {
        if (key.ctrl && key.name === 't') { ui.transcript.toggle(); return; }
        if (ui.transcript.key(key)) return;
      }
      if (history && !masked && ui.screen?.active && (['wheelup', 'wheeldown'].includes(key.name) || key.shift && ['up', 'down'].includes(key.name))) { ui.screen.scrollBy((['wheelup', 'up'].includes(key.name) ? 1 : -1) * (key.name.startsWith('wheel') ? 3 : 1)); return; }
      if (history && !masked && ui.screen?.active && ['pageup', 'pagedown'].includes(key.name)) { ui.screen.scrollBy((key.name === 'pageup' ? 1 : -1) * Math.max(1, ui.viewportRows() - 6)); return; }
      if (history && !masked && ui.screen?.active && key.name === 'end' && ui.screen.offset) { ui.screen.scrollBy(-Infinity); return; }
      if (key.ctrl && key.name === 'c') { if (onSubmit) set(''); else if (!history || masked || !chars.length) finish(null); else { set(''); dismissed = true; } return; }
      if (key.ctrl && key.name === 'd') { if (onSubmit && !chars.length) onEscape?.(); else if (!history || masked || !chars.length) finish(null); else if (cursor < chars.length) chars.splice(cursor, 1); return; }
      if (key.name === 'escape') { if (onEscape) onEscape(); else if (!history || masked) finish(null); else dismissed = true; return; }
      let suggestions = items();
      if (key.name === 'tab' && dismissed) { dismissed = false; suggestions = items(); }
      if (['up', 'down'].includes(key.name) && suggestions.length) { selected = (selected + (key.name === 'up' ? -1 : 1) + suggestions.length) % suggestions.length; navigated = true; return; }
      if (key.name === 'tab') {
        if (onSubmit && !suggestions.length) { if (value().trim() && !value().trimStart().startsWith('/') && onSubmit(value(), 'after') !== false) { remember(value()); set(''); } return; }
        if (suggestions.length) { const match = suggestions[selected] || suggestions[0]; set(match.value + (match.value.endsWith(' ') ? '' : ' ')); }
        return;
      }
      if (['return', 'enter'].includes(key.name)) {
        if (multiline && (key.shift || key.meta || key.ctrl)) { insert('\n'); return; }
        const selectingArgument = navigated || /^\/\S+\s+\S/.test(value());
        if (suggestions.length && suggestions[selected] && (!value().includes(' ') || selectingArgument)) set(suggestions[selected].value);
        if (multiline && value().endsWith(String.fromCharCode(92))) { chars.pop(); cursor = chars.length; insert('\n'); return; }
        const result = value();
        if (onSubmit) { if (result.trim() && onSubmit(result, 'steer') !== false) { remember(result); set(''); } return; }
        remember(result); finish(result); return;
      }
      if (key.name === 'up') { if (value().includes('\n') && historyIndex < 0) vertical(-1); else navigate(1); return; }
      if (key.name === 'down') { if (value().includes('\n') && historyIndex < 0) vertical(1); else navigate(-1); return; }
      if (key.ctrl && key.name === 'p') { navigate(1); return; }
      if (key.ctrl && key.name === 'n') { navigate(-1); return; }
      if (key.name === 'left') {
        if (key.ctrl || key.meta) { if (chars[cursor - 1]?.length >= PASTE_THRESHOLD) cursor--; else { while (cursor && chars[cursor - 1].length < PASTE_THRESHOLD && /\s/.test(chars[cursor - 1])) cursor--; while (cursor && chars[cursor - 1].length < PASTE_THRESHOLD && !/\s/.test(chars[cursor - 1])) cursor--; } }
        else cursor = Math.max(0, cursor - 1); return;
      }
      if (key.name === 'right') {
        if (key.ctrl || key.meta) { if (chars[cursor]?.length >= PASTE_THRESHOLD) cursor++; else { while (cursor < chars.length && chars[cursor].length < PASTE_THRESHOLD && !/\s/.test(chars[cursor])) cursor++; while (cursor < chars.length && chars[cursor].length < PASTE_THRESHOLD && /\s/.test(chars[cursor])) cursor++; } }
        else cursor = Math.min(chars.length, cursor + 1); return;
      }
      if (key.name === 'home' || key.ctrl && key.name === 'a') { while (cursor && chars[cursor - 1] !== '\n') cursor--; return; }
      if (key.name === 'end' || key.ctrl && key.name === 'e') { while (cursor < chars.length && chars[cursor] !== '\n') cursor++; return; }
      if (key.name === 'backspace' && !key.meta && !key.ctrl) { if (cursor) chars.splice(--cursor, 1); dismissed = false; selected = 0; return; }
      if (key.name === 'delete') { chars.splice(cursor, 1); return; }
      if (key.ctrl && key.name === 'u') { chars.splice(0, cursor); cursor = 0; return; }
      if (key.ctrl && key.name === 'k') { chars.splice(cursor); return; }
      if (key.ctrl && key.name === 'w' || (key.meta || key.ctrl) && key.name === 'backspace') {
        const end = cursor;
        if (chars[cursor - 1]?.length >= PASTE_THRESHOLD) cursor--;
        else { while (cursor && chars[cursor - 1].length < PASTE_THRESHOLD && /\s/.test(chars[cursor - 1])) cursor--; while (cursor && chars[cursor - 1].length < PASTE_THRESHOLD && !/\s/.test(chars[cursor - 1])) cursor--; }
        chars.splice(cursor, end - cursor); return;
      }
      if (key.ctrl || key.meta || !text || key.sequence?.startsWith('\x1b')) return;
      if (value().length + text.length > 100000) return;
      insert(clean(text).replace(/\r\n?/g, '\n'));
    },
    commit(result) { if (echo && !masked && result !== null && result.trim()) { ui.line('  ' + ui.c('1;36', '›') + ' ' + display(units(clean(result)))); ui.line(); } },
  });
}
