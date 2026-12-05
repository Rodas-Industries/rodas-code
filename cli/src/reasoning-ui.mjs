import { saveConfig } from './config.mjs';
import { REASONING_LEVELS, REASONING_MODELS, reasoningCapabilities, reasoningSetting } from './reasoning-config.mjs';

const descriptions = { default: 'Let the provider choose; omit reasoning controls', none: 'Disable reasoning when the model supports it', minimal: 'Minimal reasoning; prioritize speed', low: 'Less reasoning; faster and lighter', medium: 'Balance reasoning depth and speed', high: 'More reasoning for difficult tasks', xhigh: 'Extended reasoning; more latency and tokens', max: 'Maximum supported effort; may take longer and use more tokens' };
export async function manageReasoning(config, profile, ui, action = '', metadata) {
  const capabilities = reasoningCapabilities(profile, metadata);
  if (action === 'models' || action === 'list') {
    ui.info('Reasoning model catalog · provider metadata and custom settings take precedence');
    for (const rule of REASONING_MODELS) ui.info(rule.models.join(', ') + ' · ' + rule.levels.join(' / '));
    return profile;
  }
  if (action === 'status') { ui.info(profile.name + ' / ' + profile.model + ' · reasoning ' + (reasoningSetting(profile) || 'default') + '\nSupported: default' + (capabilities.levels.length ? ', ' + capabilities.levels.join(', ') : '') + '\nSource: ' + capabilities.source); return profile; }
  if (action === 'configure' || action === 'reset') {
    const current = Object.assign(Object.create(null), profile.modelReasoning || {});
    if (action === 'reset') delete current[profile.model];
    else {
      const backend = profile.protocol === 'messages' ? await ui.select('Thinking controls for ' + profile.model, [{ value: 'adaptive', label: 'Adaptive thinking and effort', description: 'Modern Anthropic models' }, { value: 'budget', label: 'Thinking token budget', description: 'Older Anthropic models with enabled thinking' }], { initial: capabilities.mode }) : capabilities.mode;
      if (!backend) return profile;
      const offered = profile.protocol.startsWith('gemini') ? REASONING_LEVELS.filter(level => !['xhigh', 'max', ...(profile.protocol === 'gemini-interactions' ? ['none'] : [])].includes(level)) : REASONING_LEVELS;
      const levels = await ui.multiselect('Supported reasoning levels for ' + profile.name + ' / ' + profile.model, offered.map(value => ({ value, label: value, description: descriptions[value] })), { checked: capabilities.levels });
      if (levels === null) return profile;
      const previous = current[profile.model] || {};
      current[profile.model] = { ...previous, mode: backend, levels, ...(previous.effort && !levels.includes(previous.effort) ? { effort: 'default' } : {}) };
    }
    config.profiles[profile.name].modelReasoning = current; await saveConfig(config);
    ui.info('Saved reasoning settings for ' + profile.name + ' / ' + profile.model);
    return { ...profile, modelReasoning: current };
  }
  const values = ['default', ...capabilities.levels];
  const chosen = action || await ui.select('Reasoning · ' + profile.name + ' / ' + profile.model, values.map(value => ({ value, label: value, description: descriptions[value] })), { initial: reasoningSetting(profile) || 'default' });
  if (!chosen) return profile;
  const effort = chosen === 'off' ? 'default' : chosen;
  if (!values.includes(effort)) throw new Error('Unsupported reasoning level for ' + profile.model + '. Choose ' + values.join(', ') + '. Use /reasoning configure for a custom provider or alias.');
  const modelReasoning = { ...(profile.modelReasoning || {}), [profile.model]: { ...(profile.modelReasoning?.[profile.model] || {}), ...(metadata?.reasoningCapabilities ? { discovered: metadata.reasoningCapabilities } : {}), effort } };
  config.profiles[profile.name].modelReasoning = modelReasoning; await saveConfig(config);
  ui.info('Reasoning: ' + effort + ' · saved for ' + profile.name + ' / ' + profile.model);
  return { ...profile, modelReasoning };
}
