export function groupTranscript(history = []) {
  const groups = [];
  for (const [index, turn] of history.entries()) {
    if (turn.role === 'user' && turn.source !== 'harness') groups.push({ type: 'user', key: index, turn });
    else {
      if (groups.at(-1)?.type !== 'response') groups.push({ type: 'response', key: index, turns: [] });
      groups.at(-1).turns.push(turn);
    }
  }
  return groups;
}

export function toolBatches(turns = []) {
  const batches = [];
  let batch;
  for (const [index, turn] of turns.entries()) {
    if (turn.role !== 'tool') { batch = undefined; continue; }
    if (!batch) { batch = { key: index, turns: [] }; batches.push(batch); }
    batch.turns.push(turn);
  }
  return batches;
}
