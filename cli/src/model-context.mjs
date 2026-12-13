export const DEFAULT_CONTEXT_WINDOW = 128000;
export const CONTEXT_CATALOG_DATE = '2026-12-13';
const openai = 'https://developers.openai.com/api/docs/models/';
const google = 'https://ai.google.dev/gemini-api/docs/models/';
const claude = 'https://platform.claude.com/docs/en/models/overview';
const rule = (models, contextWindow, source, extra = {}) => ({ models, contextWindow, source, ...extra });
export const CONTEXT_MODELS = [
  rule(['gpt-6.3-astra'], 1050000, openai + 'gpt-6.3-astra', { inputTokenLimit: 922000, outputTokenLimit: 128000 }),
  rule(['gpt-6.2-sol', 'gpt-6.2-astra'], 1050000, openai + 'gpt-6.2-sol', { inputTokenLimit: 922000 }),
  rule(['gpt-6.1-sol'], 1050000, openai + 'gpt-6.1-sol'),
  rule(['gpt-5.4', 'gpt-5.4-pro'], 1050000, openai + 'gpt-5.4'),
  rule(['gpt-5.2', 'gpt-5.2-pro'], 400000, openai + 'gpt-5.2'),
  rule(['gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-5-codex', 'gpt-5.1', 'gpt-5.1-codex', 'gpt-5.1-codex-max', 'gpt-5.1-codex-mini', 'gpt-5.2-codex', 'gpt-5.3-codex'], 400000, openai + 'gpt-5.3-codex'),
  rule(['o1', 'o3', 'o3-mini', 'o4-mini'], 200000, openai + 'o3'),
  rule(['gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano'], 1047576, openai + 'gpt-4.1'),
  rule(['gpt-4o', 'gpt-4o-mini'], 128000, openai + 'gpt-4o'),
  rule(['gpt-oss-120b', 'gpt-oss-20b'], 131072, openai + 'gpt-oss-120b'),
  rule(['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon'], 1048576, google + 'gemini-4-neon'),
  rule(['gemini-3-pro', 'gemini-3-flash', 'gemini-3.1-pro', 'gemini-3.1-pro-preview-customtools', 'gemini-3.1-flash-lite'], 1048576, google + 'gemini-3.1-pro-preview'),
  rule(['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'], 1048576, google + 'gemini-2.5-pro'),
  rule(['claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5', 'claude-mythos-5-2', 'claude-mythos-5-1', 'claude-mythos-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-haiku-5-5'], 1000000, claude),
  rule(['claude-opus-4-5', 'claude-opus-4-1', 'claude-opus-4', 'claude-sonnet-4-5', 'claude-sonnet-4', 'claude-haiku-4-5'], 200000, claude),
  rule(['qwen3.8-27b'], 262144, 'https://huggingface.co/Qwen/Qwen3.8-27B'),
  rule(['qwen3.5-397b-a17b'], 262144, 'https://huggingface.co/Qwen/Qwen3.5-397B-A17B'),
  rule(['llama-3.3-70b-instruct'], 131072, 'https://huggingface.co/meta-llama/Llama-3.3-70B-Instruct'),
  rule(['mistral-large-4-0', 'mistral-large-4-1t-a52b'], 1000000, 'https://docs.mistral.ai/models/mistral-large-4-0'),
  rule(['mistral-large-3-25-12', 'mistral-large-2512'], 262144, 'https://docs.mistral.ai/models/mistral-large-3-25-12'),
  rule(['mistral-small-3-2-25-06', 'mistral-small-2506'], 131072, 'https://docs.mistral.ai/models/mistral-small-3-2-25-06'),
  rule(['devstral-2-25-12', 'devstral-2512'], 262144, 'https://docs.mistral.ai/models/devstral-2-25-12'),
  rule(['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017'], 1000000, 'https://api-docs.deepseek.com/quick_start/pricing/'),
];

function canonical(model) {
  return String(model || '').split('/').at(-1).toLowerCase().replace(/^(?:global[.])?anthropic[.]/, '').replace(/(claude-[a-z]+-\d)[.](\d)/, '$1-$2');
}

function knownModel(model) {
  const id = canonical(model);
  return CONTEXT_MODELS.find(entry => entry.models.some(name => id === name || id.startsWith(name + '-') && /^(?:\d{8}|\d{4}-\d{2}-\d{2}|latest|preview(?:-\d{2}-\d{2})?)$/.test(id.slice(name.length + 1))));
}

const valid = value => Number.isSafeInteger(value) && value >= 4096 && value <= 100000000;
const first = (...values) => values.find(valid);
export function contextMetadata(model) {
  if (!model || typeof model !== 'object') return undefined;
  const contextWindow = first(model.contextWindow, model.context_window, model.context_length, model.max_model_len, model.limits?.context_window, model.top_provider?.context_length);
  const inputTokenLimit = first(model.inputTokenLimit, model.input_token_limit, model.max_input_tokens, model.max_input_token_count, model.limits?.max_input_tokens);
  const outputTokenLimit = first(model.outputTokenLimit, model.output_token_limit, model.max_output_tokens, model.max_tokens, model.top_provider?.max_completion_tokens);
  return contextWindow || inputTokenLimit ? { ...(contextWindow ? { contextWindow } : {}), ...(inputTokenLimit ? { inputTokenLimit } : {}), ...(outputTokenLimit ? { outputTokenLimit } : {}) } : undefined;
}

export function modelContext(profile, metadata) {
  if (valid(profile.contextWindow)) return { window: profile.contextWindow, source: 'configured', fallback: false };
  const discovered = contextMetadata(metadata) || contextMetadata(profile.modelContexts?.[profile.model]);
  if (discovered) return { window: discovered.contextWindow || discovered.inputTokenLimit, inputTokenLimit: discovered.inputTokenLimit, source: 'provider metadata', fallback: false };
  const known = knownModel(profile.model);
  if (known) return { window: known.contextWindow, inputTokenLimit: known.inputTokenLimit, source: 'model default', reference: known.source, fallback: false };
  return { window: DEFAULT_CONTEXT_WINDOW, source: 'fallback', fallback: true };
}

export function retainModelContexts(profile, models) {
  let changed = false;
  const saved = Object.assign(Object.create(null), profile.modelContexts || {});
  for (const model of models) {
    const limits = contextMetadata(model);
    if (typeof model.id !== 'string' || !limits) continue;
    if (JSON.stringify(saved[model.id]) !== JSON.stringify(limits)) {
      saved[model.id] = limits;
      changed = true;
    }
  }
  if (changed) profile.modelContexts = saved;
  return changed;
}
