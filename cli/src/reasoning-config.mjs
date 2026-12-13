export const REASONING_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const claudeSource = 'https://platform.claude.com/docs/en/build-with-claude/effort';
const openaiSource = 'https://developers.openai.com/api/docs/guides/reasoning';
const geminiSource = 'https://ai.google.dev/gemini-api/docs/thinking';
export const REASONING_MODELS = [
  { models: ['gpt-6.3-astra'], levels: ['low', 'medium', 'high', 'xhigh', 'max'], mode: 'effort', source: openaiSource },
  { models: ['gpt-6.1-sol', 'gpt-6.2-sol'], levels: ['low', 'medium', 'high', 'xhigh', 'max'], mode: 'effort', source: 'Rodas alias defaults; provider metadata takes precedence' },
  { models: ['gemini-4-neon', 'gemini-4-hydrogen'], levels: ['low', 'medium', 'high', 'xhigh'], mode: 'level', source: 'Rodas alias defaults; provider metadata takes precedence' },
  { models: ['claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5', 'claude-mythos-5-2', 'claude-mythos-5-1', 'claude-mythos-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5'], levels: ['low', 'medium', 'high', 'xhigh', 'max'], mode: 'adaptive', source: claudeSource },
  { models: ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-mythos-preview'], levels: ['low', 'medium', 'high', 'max'], mode: 'adaptive', source: claudeSource },
  { models: ['claude-opus-4-5'], levels: ['low', 'medium', 'high'], mode: 'budget', source: claudeSource },
  { models: ['claude-3-7-sonnet', 'claude-sonnet-4', 'claude-sonnet-4-5', 'claude-opus-4', 'claude-opus-4-1', 'claude-haiku-4-5'], levels: ['low', 'medium', 'high'], mode: 'budget', source: 'https://platform.claude.com/docs/en/build-with-claude/extended-thinking' },
  { models: ['gpt-5.1-codex-max', 'gpt-5.2-codex', 'gpt-5.3-codex', 'gpt-6.2-sol'], levels: ['low', 'medium', 'high', 'xhigh'], mode: 'effort', source: openaiSource },
  { models: ['gpt-5.2-pro'], levels: ['medium', 'high', 'xhigh'], mode: 'effort', source: openaiSource },
  { models: ['gpt-5.2', 'gpt-5.4'], levels: ['none', 'low', 'medium', 'high', 'xhigh'], mode: 'effort', source: openaiSource },
  { models: ['gpt-5.1'], levels: ['none', 'low', 'medium', 'high'], mode: 'effort', source: openaiSource },
  { models: ['gpt-5', 'gpt-5-mini', 'gpt-5-nano'], levels: ['minimal', 'low', 'medium', 'high'], mode: 'effort', source: openaiSource },
  { models: ['o1', 'o3', 'o3-mini', 'o4-mini'], levels: ['low', 'medium', 'high'], mode: 'effort', source: openaiSource },
  { models: ['gemini-3-pro', 'gemini-3.1-pro'], levels: ['low', 'high'], mode: 'level', source: geminiSource },
  { models: ['gemini-3-flash'], levels: ['minimal', 'low', 'medium', 'high'], mode: 'level', source: geminiSource },
  { models: ['gemini-2.5-pro'], levels: ['minimal', 'low', 'medium', 'high'], mode: 'budget', source: geminiSource },
  { models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite'], levels: ['none', 'minimal', 'low', 'medium', 'high'], mode: 'budget', source: geminiSource },
];
const modes = ['effort', 'adaptive', 'budget', 'level'];
const canonical = model => String(model || '').split('/').at(-1).toLowerCase().replace(/(claude-[a-z]+-\d)\.(\d)/, '$1-$2');
const matches = (model, id) => model === id || model.startsWith(id + '-') && /^(?:\d{8}|latest|preview(?:-\d{2}-\d{2})?)$/.test(model.slice(id.length + 1));
export function reasoningMetadata(model) {
  const value = model?.reasoning ?? model?.capabilities?.reasoning;
  const levels = model?.supported_reasoning_efforts ?? model?.reasoning_effort_levels ?? (Array.isArray(value) ? value : value?.levels ?? value?.effort_levels);
  if (value === false) return { levels: [] };
  if (!Array.isArray(levels)) return undefined;
  const accepted = [...new Set(levels.filter(level => REASONING_LEVELS.includes(level)))];
  return { levels: accepted, ...(modes.includes(value?.mode) ? { mode: value.mode } : {}) };
}
export function reasoningCapabilities(profile, metadata) {
  const override = profile.modelReasoning?.[profile.model];
  const published = metadata?.reasoningCapabilities ?? reasoningMetadata(metadata) ?? override?.discovered;
  const id = canonical(profile.model);
  const known = REASONING_MODELS.find(rule => rule.models.some(model => matches(id, model)));
  const inferredMode = profile.protocol === 'messages' ? known?.mode === 'budget' ? 'budget' : 'adaptive' : profile.protocol === 'gemini' && known?.mode === 'budget' ? 'budget' : profile.protocol?.startsWith('gemini') ? 'level' : 'effort';
  const fallback = profile.protocol === 'messages' ? [] : ['low', 'medium', 'high'];
  let levels = override?.levels ?? published?.levels ?? known?.levels ?? fallback;
  if (profile.protocol === 'gemini-interactions') levels = levels.filter(level => level !== 'none');
  return { levels: [...levels], mode: override?.mode ?? published?.mode ?? inferredMode, source: override?.levels ? 'custom model settings' : published ? 'provider metadata' : known?.source || 'unverified provider defaults', known: !!(override?.levels || published || known) };
}
export function reasoningSetting(profile) {
  const model = profile.modelReasoning?.[profile.model];
  const value = model?.effort ?? profile.reasoning;
  return ['default', 'off', undefined].includes(value) ? undefined : value;
}
export function validateReasoningSelection(profile) {
  const effort = reasoningSetting(profile), capability = reasoningCapabilities(profile);
  if (effort && capability.known && !capability.levels.includes(effort)) throw new Error('Reasoning ' + effort + ' is unsupported for ' + profile.model + '. Use /reasoning default or select ' + capability.levels.join(', ') + '.');
}
export function validateReasoningConfig(profile) {
  if (profile.reasoning !== undefined && !['off', 'default', ...REASONING_LEVELS].includes(profile.reasoning)) throw new Error('Invalid reasoning effort. Use default, none, minimal, low, medium, high, xhigh, or max.');
  if (profile.modelReasoning !== undefined) {
    if (!profile.modelReasoning || Array.isArray(profile.modelReasoning) || typeof profile.modelReasoning !== 'object') throw new Error('modelReasoning must map model IDs to reasoning settings.');
    for (const entry of Object.values(profile.modelReasoning)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || entry.mode !== undefined && !modes.includes(entry.mode) || entry.effort !== undefined && !['default', 'off', ...REASONING_LEVELS].includes(entry.effort) || entry.levels !== undefined && (!Array.isArray(entry.levels) || entry.levels.some(level => !REASONING_LEVELS.includes(level)))) throw new Error('Invalid per-model reasoning settings.');
      if (entry.discovered !== undefined && (!entry.discovered || !Array.isArray(entry.discovered.levels) || entry.discovered.levels.some(level => !REASONING_LEVELS.includes(level)) || entry.discovered.mode !== undefined && !modes.includes(entry.discovered.mode))) throw new Error('Invalid discovered reasoning capabilities.');
    }
  }
}
export function messagesReasoning(profile) {
  const effort = reasoningSetting(profile); if (!effort) return {};
  if (effort === 'none') return { thinking: { type: 'disabled' } };
  const capability = reasoningCapabilities(profile);
  if (capability.mode === 'budget') {
    const desired = { minimal: 1024, low: 1024, medium: 4096, high: 8192, xhigh: 16384, max: 32768 }[effort];
    const budget = Math.min(desired, (profile.maxTokens || 8192) - 1);
    if (budget < 1024) throw new Error('Messages thinking requires maxTokens greater than 1024. Increase maxTokens or use /reasoning default.');
    return { thinking: { type: 'enabled', budget_tokens: budget } };
  }
  return { thinking: { type: 'adaptive' }, output_config: { effort } };
}
