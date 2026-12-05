const linesOf = text => { const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n'); if (lines.at(-1) === '') lines.pop(); return lines; };
function operations(before, after) {
  const result = [];
  const emit = (type, text) => result.push({ type, text });
  const walk = (a0, a1, b0, b1, depth = 0) => {
    while (a0 < a1 && b0 < b1 && before[a0] === after[b0]) { emit(' ', before[a0++]); b0++; }
    let tail = 0;
    while (a0 < a1 - tail && b0 < b1 - tail && before[a1 - tail - 1] === after[b1 - tail - 1]) tail++;
    a1 -= tail; b1 -= tail;
    const n = a1 - a0, m = b1 - b0;
    if (!n || !m) { for (let a = a0; a < a1; a++) emit('-', before[a]); for (let b = b0; b < b1; b++) emit('+', after[b]); }
    else if ((n + 1) * (m + 1) <= 250000) {
      const stride = m + 1, table = new Uint32Array((n + 1) * stride);
      for (let a = n - 1; a >= 0; a--) for (let b = m - 1; b >= 0; b--) table[a * stride + b] = before[a0 + a] === after[b0 + b] ? 1 + table[(a + 1) * stride + b + 1] : Math.max(table[(a + 1) * stride + b], table[a * stride + b + 1]);
      let a = 0, b = 0;
      while (a < n || b < m) {
        if (a < n && b < m && before[a0 + a] === after[b0 + b]) { emit(' ', before[a0 + a++]); b++; }
        else if (a < n && (b === m || table[(a + 1) * stride + b] >= table[a * stride + b + 1])) emit('-', before[a0 + a++]);
        else emit('+', after[b0 + b++]);
      }
    } else {
      const unique = (values, start, end) => { const map = new Map(); for (let i = start; i < end; i++) map.set(values[i], map.has(values[i]) ? -1 : i); return map; };
      const aMap = unique(before, a0, a1), bMap = unique(after, b0, b1), pairs = [];
      for (let a = a0; a < a1; a++) { const b = bMap.get(before[a]); if (aMap.get(before[a]) === a && b >= 0) pairs.push({ a, b }); }
      const tails = [], previous = new Int32Array(pairs.length).fill(-1);
      for (let i = 0; i < pairs.length; i++) {
        let low = 0, high = tails.length; while (low < high) { const mid = (low + high) >>> 1; if (pairs[tails[mid]].b < pairs[i].b) low = mid + 1; else high = mid; }
        previous[i] = low ? tails[low - 1] : -1; tails[low] = i;
      }
      const anchors = []; for (let i = tails.at(-1); i !== undefined && i >= 0; i = previous[i]) anchors.push(pairs[i]); anchors.reverse();
      if (!anchors.length || depth > 24) { for (let a = a0; a < a1; a++) emit('-', before[a]); for (let b = b0; b < b1; b++) emit('+', after[b]); }
      else {
        let a = a0, b = b0;
        for (const anchor of anchors) { walk(a, anchor.a, b, anchor.b, depth + 1); emit(' ', before[anchor.a]); a = anchor.a + 1; b = anchor.b + 1; }
        walk(a, a1, b, b1, depth + 1);
      }
    }
    for (let i = 0; i < tail; i++) emit(' ', before[a1 + i]);
  };
  walk(0, before.length, 0, after.length); return result;
}
export function fileChange(path, before, after) {
  const ops = operations(linesOf(before), linesOf(after));
  let old = 1, next = 1, added = 0, removed = 0;
  for (const op of ops) { op.old = old; op.next = next; if (op.type !== '+') old++; else added++; if (op.type !== '-') next++; else removed++; }
  const ranges = [];
  for (let i = 0; i < ops.length; i++) if (ops[i].type !== ' ') {
    const start = Math.max(0, i - 3), end = Math.min(ops.length, i + 4), last = ranges.at(-1);
    if (last && start <= last.end) last.end = end; else ranges.push({ start, end });
  }
  const diff = [`--- ${before === null ? '/dev/null' : 'a/' + path}`, `+++ b/${path}`];
  for (const { start, end } of ranges) {
    const region = ops.slice(start, end), oldCount = region.filter(op => op.type !== '+').length, newCount = region.filter(op => op.type !== '-').length;
    diff.push(`@@ -${oldCount ? region[0].old : Math.max(0, region[0].old - 1)},${oldCount} +${newCount ? region[0].next : Math.max(0, region[0].next - 1)},${newCount} @@`, ...region.map(op => op.type + op.text));
  }
  if (before !== null && before !== after && !ranges.length) diff.push(String.fromCharCode(92) + ' Line endings or final newline changed');
  else if (ranges.length && (!after.endsWith('\n') || before !== null && !before.endsWith('\n'))) diff.push(String.fromCharCode(92) + ' No newline at end of file on one side');
  return { path, kind: before === null ? 'create' : 'edit', added, removed, diff: diff.join('\n') };
}
export function changePreview(change, limit = 10) {
  const lines = change.diff.split('\n').slice(2);
  return [...lines.slice(0, limit), ...(lines.length > limit ? [`… ${lines.length - limit} more diff lines · Ctrl+T to expand`] : [])];
}
