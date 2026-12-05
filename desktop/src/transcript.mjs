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
