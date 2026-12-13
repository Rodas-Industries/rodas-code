import { createHash } from 'node:crypto';
import { withCredentials, validateProfile, savedKeys, saveConfig, credentialCandidates, dataDir, modelProtocol } from './config.mjs';
import { discoverModels } from './providers.mjs';
import { clean } from './ui.mjs';
import { retainModelContexts } from './model-context.mjs';

export const MODEL_CACHE_TTL = 10 * 60 * 1000;
const discoveryCaches = new WeakMap();
async function cachedDiscovery(profile, { discover, signal, refresh, now }) {
  signal?.throwIfAborted();
  let cache = discoveryCaches.get(discover);
  if (!cache) { cache = new Map(); discoveryCaches.set(discover, cache); }
  const key = createHash('sha256').update(JSON.stringify({ home: dataDir(), name: profile.name, baseUrl: profile.baseUrl, protocol: profile.protocol, clientIdentity: profile.clientIdentity, userAgent: profile.userAgent, headers: profile.headers, credentials: credentialCandidates(profile) })).digest('hex');
  const entry = cache.get(key);
  if (!refresh && entry && now >= entry.time && now - entry.time < MODEL_CACHE_TTL) return { models: structuredClone(entry.models) };
  let models;
  try { models = await discover(profile, { signal }); }
  catch (error) {
    signal?.throwIfAborted();
    if (!entry || now < entry.time) throw error;
    return { models: structuredClone(entry.models), stale: true, error: error.message + ' Showing previously cached models; /model refresh retries discovery.' };
  }
  signal?.throwIfAborted();
  if (!Array.isArray(models)) throw new Error('Model discovery must return a model list.');
  cache.delete(key);
  cache.set(key, { time: now, models: structuredClone(models) });
  if (cache.size > 128) cache.delete(cache.keys().next().value);
  return { models };
}
export async function collectModels(config, { current, only, discover = discoverModels, signal, timeoutMs, includeHidden = false, refresh = false, now = Date.now() } = {}) {
  const names = only ? [only] : Object.keys(config.profiles);
  const results = await Promise.allSettled(names.map(async name => {
    if (!Object.hasOwn(config.profiles, name)) throw new Error(`Unknown provider: ${name}`);
    const profile = current?.name === name ? current : { ...withCredentials(config, name), ignoreGlobalKey: name !== config.activeProfile };
    let models = [], error, stale = false;
    const providerSignal = timeoutMs ? AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]) : signal;
    try { validateProfile(profile); const result = await cachedDiscovery(profile, { discover, signal: providerSignal, refresh, now }); models = result.models; error = result.error; stale = !!result.stale; } catch (failure) { error = failure.message; }
    const ids = new Map(models.map(model => [model.id, model]));
    if (profile.model && !ids.has(profile.model)) ids.set(profile.model, { id: profile.model, configured: true });
    for (const id of config.profiles[name].enabledModels || []) if (!ids.has(id)) ids.set(id, { id, configured: true });
    return { error, provider: name, models: [...ids.values()].map(model => ({ ...model, ...(stale ? { stale: true } : {}), provider: name, providerLabel: profile.label || name, protocol: modelProtocol(config.profiles[name], model.id) })) };
  }));
  const models = [], errors = [];
  signal?.throwIfAborted();
  results.forEach((result, index) => {
    if (result.status === 'rejected') errors.push({ provider: names[index], message: result.reason.message });
    else { models.push(...result.value.models); if (result.value.error) errors.push({ provider: result.value.provider, message: result.value.error }); }
  });
  let contextsChanged = false;
  for (const name of names) {
    const entries = models.filter(model => model.provider === name);
    if (retainModelContexts(config.profiles[name], entries)) contextsChanged = true;
    if (current?.name === name) current.modelContexts = config.profiles[name].modelContexts;
  }
  if (contextsChanged) await saveConfig(config);
  const allModels = models.sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
  return { models: includeHidden ? allModels : allModels.filter(model => !Array.isArray(config.profiles[model.provider].enabledModels) || config.profiles[model.provider].enabledModels.includes(model.id)), allModels, errors };
}
export async function manageModels(config, ui, { current, only, discover, refresh = false } = {}) {
  const provider = only || await ui.select('Provider model visibility', Object.entries(config.profiles).map(([value, profile]) => ({ value, label: value, description: profile.model })));
  if (!provider) return;
  if (!Object.hasOwn(config.profiles, provider)) throw new Error('Unknown provider: ' + provider);
  if (!ui.multiselect) throw new Error('Model checklist requires an interactive terminal.');
  const catalog = await collectModels(config, { current, only: provider, discover, includeHidden: true, refresh });
  if (catalog.errors.length) throw new Error(catalog.errors[0].message);
  const profile = config.profiles[provider], ids = catalog.models.map(model => model.id);
  const selected = await ui.multiselect('Models shown for ' + provider, ids.map(value => ({ value, label: value })), { checked: profile.enabledModels || ids });
  if (selected === null) return;
  profile.enabledModels = selected; profile.knownModels = ids; await saveConfig(config);
  ui.info('Saved ' + selected.length + ' visible models for ' + provider + '. Explicit /model provider/model-id remains available.');
}
export function modelTarget(config, value, current, models = []) {
  const target = (name, model) => {
    const saved = config.profiles[name];
    const profile = { ...(current?.name === name ? current : withCredentials(config, name)), model, modelProtocols: saved.modelProtocols, modelContexts: saved.modelContexts, protocol: modelProtocol(saved, model) };
    validateProfile(profile);
    return profile;
  };
  const slash = value.indexOf('/');
  if (slash > 0 && Object.hasOwn(config.profiles, value.slice(0, slash))) {
    const name = value.slice(0, slash), model = value.slice(slash + 1);
    if (!model) throw new Error('Use provider/model-id.');
    return target(name, model);
  }
  const matches = models.filter(model => model.id === value);
  if (matches.length > 1) throw new Error(`This model exists on multiple providers. Choose ${matches.map(model => `${model.provider}/${model.id}`).join(' or ')}.`);
  return target(matches.length ? matches[0].provider : current.name, value);
}
export async function showModels(config, ui, { current, only, json = false, select = false, discover, refresh = false, onCatalog = () => {} } = {}) {
  ui.startSpinner('Loading models from providers');
  const controller = new AbortController(), stopCancel = ui.watchCancel?.(controller) || (() => {});
  let catalog; try { catalog = await collectModels(config, { current, only, discover, signal: controller.signal, refresh }); } finally { stopCancel(); ui.stopSpinner(); }
  if (!json && ui.multiselect && (ui.input ? !!ui.input.isTTY : ui.output?.isTTY !== false)) {
    let changed = false;
    for (const [provider, profile] of Object.entries(config.profiles)) {
      if (!Array.isArray(profile.enabledModels)) continue;
      const discovered = catalog.allModels.filter(model => model.provider === provider && !model.configured).map(model => model.id);
      const unseen = discovered.filter(id => !(profile.knownModels || profile.enabledModels).includes(id));
      if (!unseen.length) continue;
      const added = await ui.multiselect(provider + ': ' + unseen.length + ' new models discovered - choose models to add', unseen.map(value => ({ value, label: value })), { checked: [] });
      if (added === null) continue;
      profile.enabledModels = [...new Set([...profile.enabledModels, ...added])]; profile.knownModels = [...new Set([...(profile.knownModels || []), ...discovered])]; changed = true;
    }
    if (changed) { await saveConfig(config); catalog.models = catalog.allModels.filter(model => !Array.isArray(config.profiles[model.provider].enabledModels) || config.profiles[model.provider].enabledModels.includes(model.id)); }
  }
  onCatalog(catalog);
  if (json) { process.stdout.write(JSON.stringify(catalog.models) + '\n'); return; }
  if (select && typeof ui.select === 'function' && ui.output?.isTTY !== false) {
    catalog.errors.forEach(error => ui.info(`${error.provider}: ${error.message}`));
    const picked = await ui.select('Choose a model', catalog.models.map(model => ({
      value: `${model.provider}/${model.id}`, label: model.id,
      description: `${model.provider} · ${model.protocol}${model.configured ? ' · configured' : ''}`,
    })), { initial: `${current?.name}/${current?.model}`, allowCustom: true, placeholder: 'Search models or providers; type any model ID', customLabel: `Custom model on ${current?.name}` });
    if (picked !== null) return modelTarget(config, picked, current, catalog.models);
    return;
  }
  ui.line();
  catalog.models.forEach((model, index) => {
    const selected = current?.name === model.provider && current?.model === model.id;
    ui.line(`  ${String(index + 1).padStart(3)} ${selected ? ui.c('36', '●') : ' '} ${ui.c('36', clean(model.provider).padEnd(16))} ${ui.c('1', clean(model.id))} ${ui.muted('· ' + clean(model.protocol) + (model.configured ? ' · configured' : ''))}`);
  });
  catalog.errors.forEach(error => ui.info(`${error.provider}: ${error.message}`));
  if (!catalog.models.length) ui.info('No models available. Use /setup to add a provider, or specify /model provider/model-id.');
  else ui.info(`${catalog.models.length} models across ${new Set(catalog.models.map(model => model.provider)).size} providers`);
  ui.line();
  if (!select) return;
  const input = await ui.question(`  Choose a number or provider/model-id ${ui.muted('[Enter to keep current]')}: `);
  if (!input?.trim()) return;
  const value = input.trim();
  if (/^\d+$/.test(value)) {
    const model = catalog.models[Number(value) - 1]; if (!model) throw new Error('Choose a number from the list.');
    return modelTarget(config, `${model.provider}/${model.id}`, current);
  }
  return modelTarget(config, value, current, catalog.models);
}
