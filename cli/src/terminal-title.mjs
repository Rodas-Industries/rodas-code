export function ownTerminalTitle({ input, output, runtime = process }) {
  if (runtime.platform !== 'win32' || !input?.isTTY || !output?.isTTY) return () => {};
  let previous;
  try {
    previous = runtime.title;
    runtime.title = 'Rodas CLI';
  } catch { return () => {}; }
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    runtime.removeListener('exit', restore);
    try { runtime.title = previous; } catch {}
  };
  runtime.once('exit', restore);
  return restore;
}
