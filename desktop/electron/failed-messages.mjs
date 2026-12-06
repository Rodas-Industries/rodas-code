export function removableFailedMessages(session) {
  const indices = new Set();
  if (session?.run?.status !== 'error') return indices;
  for (let index = session.history.length - 1; index >= 0; index--) {
    const turn = session.history[index];
    if (turn.role !== 'user' || turn.source === 'harness' || turn.compacted) break;
    indices.add(index);
  }
  return indices;
}
