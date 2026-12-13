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

export function responseSections(turns = []) {
  const sections = [];
  let tools;
  for (const [index, turn] of turns.entries()) {
    if (turn.role === 'tool' || turn.role === 'assistant' && !turn.text?.trim() && !turn.thinking) {
      if (!tools) { tools = { type: 'tools', key: index, turns: [] }; sections.push(tools); }
      tools.turns.push(turn);
    } else {
      tools = undefined;
      sections.push({ type: 'message', key: index, turn });
    }
  }
  return sections.filter(section => section.type !== 'tools' || section.turns.some(turn => turn.role === 'tool'));
}
