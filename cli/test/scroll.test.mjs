import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { UI, clean } from '../src/ui.mjs';
import { listenKeys } from '../src/terminal.mjs';

const paint = () => new Promise(resolve => setImmediate(resolve));
const wheel = (direction, modifiers = 0) => '\x1b[<' + (64 + (direction === 'down' ? 1 : 0) + modifiers) + ';10;5M';
function terminal(t, { rows = 24, columns = 100 } = {}) {
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = true; input.isRaw = false; input.setRawMode = raw => { input.isRaw = raw; };
  output.isTTY = true; output.rows = rows; output.columns = columns;
  let bytes = ''; output.on('data', chunk => { bytes += chunk; });
  const ui = new UI({ input, output, color: false });
  ui.screenHeader = () => ['RODAS', 'EDIT MODE', 'workspace'];
  ui.startScreen();
  ui.writeOutput(Array.from({ length: 120 }, (_, index) => 'History line ' + index).join('\n') + '\n');
  t.after(() => {
    ui.taskInput?.close(); ui.closeScreen();
    assert.equal(input.isRaw, false); assert.equal(input.listenerCount('data'), 0); assert.equal(input.listenerCount('keypress'), 0); assert.equal(output.listenerCount('resize'), 0);
  });
  return { ui, input, output, bytes: () => bytes };
}
const visible = ui => JSON.parse(ui.screen.frame)[1].map(clean);

test('fragmented SGR wheel events decode directions and modifiers without leaking clicks', () => {
  const input = new PassThrough(), events = [];
  const stop = listenKeys(input, (text, key) => events.push({ text, ...key }));
  input.write('\x1b[<6'); input.write('4;10;'); input.write('5M'); input.write(wheel('down', 20));
  for (const raw of ['\x1b[<0;10;5M', '\x1b[<0;10;5m', '\x1b[<64;10;5m', '\x1b[<66;10;5M', '\x1b[<65;0;5M']) input.write(raw);
  assert.deepEqual(events.map(event => event.name), ['wheelup', 'wheeldown']);
  assert.equal(events[0].column, 10); assert.equal(events[0].row, 5);
  assert.equal(events[1].shift, true); assert.equal(events[1].ctrl, true);
  stop(); assert.equal(input.listenerCount('data'), 0);
});

test('fragmented legacy wheel reports are consumed as whole events', () => {
  const input = new PassThrough(), events = [];
  const stop = listenKeys(input, (_, key) => events.push(key.name));
  input.write('\x1b[M'); input.write(String.fromCharCode(96, 42)); input.write(String.fromCharCode(37));
  input.write('\x1b[M' + String.fromCharCode(97, 42, 37));
  input.write('\x1b[M' + String.fromCharCode(32, 42, 37));
  assert.deepEqual(events, ['wheelup', 'wheeldown']); stop();
});

test('enhanced keyboard page and home keys decode without private-use text', () => {
  const input = new PassThrough(), events = [];
  const stop = listenKeys(input, (text, key) => events.push([text, key.name]));
  for (const code of [57354, 57355, 57356, 57357]) input.write('\x1b[' + code + 'u');
  assert.deepEqual(events, [[undefined, 'pageup'], [undefined, 'pagedown'], [undefined, 'home'], [undefined, 'end']]); stop();
});

test('full screen enables mouse reporting and restores terminal modes on close', t => {
  const term = terminal(t);
  assert.ok(term.bytes().includes('\x1b[?1000h\x1b[?1006h'));
  term.ui.closeScreen();
  assert.ok(term.bytes().includes('\x1b[?1006l\x1b[?1000l'));
  const length = term.bytes().length; term.ui.closeScreen(); assert.equal(term.bytes().length, length);
});

test('mouse wheel and both page-key encodings scroll idle history while preserving the draft', async t => {
  const { ui, input } = terminal(t);
  const prompt = ui.prompt(); input.write('keep this draft');
  input.write(wheel('up')); await paint(); ui.screen.draw();
  assert.ok(ui.screen.offset > 0); assert.match(visible(ui).join('\n'), /Earlier output/);
  const offset = ui.screen.offset; input.write(wheel('down')); await paint(); ui.screen.draw(); assert.ok(ui.screen.offset < offset);
  for (const raw of ['\x1b[5~', '\x1b[57354u']) {
    input.write(raw); await paint(); ui.screen.draw(); assert.ok(ui.screen.offset > 0);
    input.write('\x1b[57357u'); await paint(); ui.screen.draw(); assert.equal(ui.screen.offset, 0);
  }
  input.write('\x1b[1;2A'); await paint(); ui.screen.draw(); assert.equal(ui.screen.offset, 1);
  input.write('\x1b[1;2B'); await paint(); ui.screen.draw(); assert.equal(ui.screen.offset, 0);
  input.write('\r'); assert.equal(await prompt, 'keep this draft');
});

test('scrolling works before the first screen draw and clamps at either end', t => {
  const { ui } = terminal(t);
  ui.screen.scrollBy(3); ui.screen.draw(); assert.equal(ui.screen.offset, 3);
  ui.screen.scrollBy(Infinity); ui.screen.draw(); assert.match(visible(ui)[3], /History line 0/);
  ui.screen.scrollBy(-Infinity); ui.screen.draw(); assert.equal(ui.screen.offset, 0);
});

test('appended output keeps the same scrolled viewport and latest mode follows new output', t => {
  const { ui } = terminal(t);
  ui.screen.setPrompt({ lines: ['Draft stays below'], cursor: { row: 0, column: 0 } });
  ui.screen.scrollBy(30); ui.screen.draw(); const before = visible(ui).slice(3, -1), offset = ui.screen.offset;
  ui.writeOutput('New line 1\nNew line 2\nNew line 3\n'); ui.screen.draw();
  assert.deepEqual(visible(ui).slice(3, -1), before); assert.equal(ui.screen.offset, offset + 3);
  ui.screen.scrollBy(-Infinity); ui.writeOutput('Latest line\n'); ui.screen.draw();
  assert.equal(ui.screen.offset, 0); assert.ok(visible(ui).includes('Latest line'));
  ui.screen.clear(); ui.writeOutput('Fresh conversation'); ui.screen.draw(); assert.equal(ui.screen.offset, 0); assert.equal(ui.screen.anchorEnd, undefined);
});

test('scrollback remains readable during active work without cancelling or losing queued drafts', async t => {
  const { ui, input } = terminal(t), controller = new AbortController(), submitted = [];
  ui.setTranscript(() => ({ id: 'scrolling-task', history: [] }));
  const task = ui.startTaskInput({ controller, onSubmit: (text, timing) => submitted.push({ text, timing }) });
  task.modelText('Live response '.repeat(100)); input.write('Draft for later');
  input.write(wheel('up')); await paint(); ui.screen.draw();
  assert.ok(ui.screen.offset > 0);
  const historyRows = visible(ui).filter(line => line.startsWith('History line '));
  assert.ok(historyRows.length >= 5, JSON.stringify(visible(ui)));
  assert.equal(controller.signal.aborted, false); assert.equal(task.controls.value(), 'Draft for later');
  input.write('\x1b[F'); await paint(); ui.screen.draw(); assert.equal(ui.screen.offset, 0);
  input.write('\t'); assert.deepEqual(submitted, [{ text: 'Draft for later', timing: 'after' }]);
  task.close();
});

test('one wheel step moves exactly three rows without dropping the live response preview', async t => {
  const { ui, input } = terminal(t), controller = new AbortController();
  const task = ui.startTaskInput({ controller, onSubmit() {} });
  task.card('Read file', ['First tool line', 'Second tool line']);
  task.modelText('Live response '.repeat(100)); input.write('draft');
  await paint(); ui.screen.draw();
  const footerRows = ui.screen.prompt.lines.length;
  const body = () => visible(ui).slice(3, -footerRows).map(line => line.replace(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g, '⠋'));
  const before = body();
  assert.ok(before.some(line => line.includes('Live response')));
  input.write(wheel('up')); await paint(); ui.screen.draw();
  assert.equal(ui.screen.offset, 3);
  assert.deepEqual(body().slice(3), before.slice(0, -3));
  const scrolled = body();
  task.modelText(' More streamed text'); await paint(); ui.screen.draw();
  assert.deepEqual(body(), scrolled);
  input.write(wheel('down')); await paint(); ui.screen.draw();
  assert.equal(ui.screen.offset, 0); assert.deepEqual(body(), before);
  input.write(wheel('up') + wheel('up') + wheel('up')); await paint(); ui.screen.draw();
  assert.equal(ui.screen.offset, 9);
  assert.deepEqual(body().slice(9), before.slice(0, -9));
  assert.equal(controller.signal.aborted, false); assert.equal(task.controls.value(), 'draft');
  task.close();
});

test('expanded transcript consumes wheel events without changing main history or cancelling work', async t => {
  const { ui, input } = terminal(t), controller = new AbortController();
  const session = { id: 'wheel-transcript', history: [{ role: 'assistant', text: Array.from({ length: 100 }, (_, index) => 'Transcript line ' + index).join('\n') }] };
  ui.setTranscript(() => session);
  const task = ui.startTaskInput({ controller, onSubmit() {} }); input.write('draft'); input.write('\x14'); await paint();
  assert.equal(ui.transcript.expanded, true); input.write(wheel('up')); await paint();
  const offset = ui.transcript.offset; assert.ok(Number.isInteger(offset)); assert.equal(ui.screen.offset, 0);
  input.write(wheel('down')); await paint(); assert.equal(ui.transcript.offset, offset + 3);
  input.write('\x1b'); await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(ui.transcript.expanded, false); assert.equal(controller.signal.aborted, false); assert.equal(task.controls.value(), 'draft'); task.close();
});

test('wheel events move selectors without submitting or entering search text', async t => {
  const { ui, input } = terminal(t);
  const choices = Array.from({ length: 20 }, (_, index) => ({ value: 'model-' + index }));
  let settled = false; const selection = ui.select('Models', choices).then(value => { settled = true; return value; });
  input.write(wheel('up')); input.write(wheel('down')); await paint(); assert.equal(settled, false);
  input.write('\r'); assert.equal(await selection, 'model-3');
});

test('wheel reports cannot modify masked credentials', async t => {
  const { ui, input } = terminal(t); const secret = ui.secret('API key');
  input.write('secret'); input.write(wheel('up')); input.write(wheel('down')); input.write('\r');
  assert.equal(await secret, 'secret');
});

test('mouse-looking content inside bracketed paste cannot scroll the conversation', async t => {
  const { ui, input } = terminal(t); const prompt = ui.prompt();
  input.write('\x1b[200~before'); input.write(wheel('up')); input.write('after\x1b[201~');
  await paint(); ui.screen.draw(); assert.equal(ui.screen.offset, 0);
  input.write('\r'); assert.equal(await prompt, 'beforeafter');
});
