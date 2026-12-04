import { MODES } from './commands.mjs';
export async function choosePermission(ui, current, requested) {
  const chosen = requested || (typeof ui.select === 'function' ? await ui.select('Permissions', MODES, { initial: current }) : current);
  if (!chosen) return null;
  if (!MODES.some(item => item.value === chosen)) throw new Error('Unknown permission mode.');
  if (chosen === 'full-access' && current !== 'full-access') {
    const approved = await ui.approve('full-access', 'Enable full access for this conversation? Rodas can edit files and run shell commands without asking. Shell commands can access your computer and network and are not sandboxed.');
    if (!approved) return null;
  }
  return chosen;
}
