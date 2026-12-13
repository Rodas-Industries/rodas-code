import { PRESETS, PROTOCOLS, validateProfile, configPath, credentialsPath, savedKeys, upsertKey, credentialStore, saveConfig, saveCredentials, withCredentials, credentialCandidates, validateKeyName } from './config.mjs';
import { discoverModels } from './providers.mjs';
import { retainModelContexts } from './model-context.mjs';

export async function inputDefault(ui, label, fallback = '') {
  const result = await ui.question(`  ${label}${fallback ? ui.muted(` [${fallback}]`) : ''}: `);
  if (result === null) throw new Error('Setup cancelled.');
  return result.trim() || fallback;
}
const confirm = async (ui, prompt) => {
  if (typeof ui.select === 'function' && ui.output?.isTTY !== false) {
    const result = await ui.select(prompt, [{ value: 'no', label: 'No, continue' }, { value: 'yes', label: 'Yes' }], { initial: 'no' });
    if (result === null) throw new Error('Cancelled.');
    return result === 'yes';
  }
  const result = await ui.question(`  ${prompt} [y/N]: `);
  if (result === null) throw new Error('Cancelled.');
  return /^y(es)?$/i.test(result.trim());
};
function nextKeyName(config, profileName) {
  const names = new Set(savedKeys(config, profileName).map(entry => entry.name));
  if (!names.has('primary')) return 'primary';
  let index = 2; while (names.has(`key-${index}`)) index++; return `key-${index}`;
}
async function promptKey(config, name, ui, requestedName, { optional = false } = {}) {
  const value = await ui.question(`  API key ${ui.muted(optional ? '(hidden; Enter to keep existing or skip)' : '(hidden)')}: `, { secret: true });
  if (value === null) throw new Error('Cancelled. No API key was saved.');
  if (!value.trim()) { if (optional) return false; throw new Error('API key cannot be empty.'); }
  const keyName = requestedName || await inputDefault(ui, 'Name for this key', nextKeyName(config, name));
  validateKeyName(keyName);
  if (savedKeys(config, name).some(entry => entry.name === keyName) && !await confirm(ui, `Replace saved key ${keyName}?`)) throw new Error('Existing key kept.');
  upsertKey(config, name, keyName, value); return true;
}
export async function setup(config, ui, { flags = {}, discover = discoverModels } = {}) {
  let name;
  while (true) {
    ui.line(); ui.line(`  ${ui.c('1;96', 'Set up Rodas')}`);
    ui.info('Paste keys directly; input is masked and never added to history.');
    ui.info(`Saved keys are stored locally, unencrypted, in ${credentialsPath()}.`);
    ui.line();
    const keyboard = typeof ui.select === 'function' && ui.output?.isTTY !== false;
    if (!keyboard) Object.entries(PRESETS).forEach(([id, preset], index) => ui.line(`  ${index + 1}  ${ui.c('36', id.padEnd(12))} ${preset.label}`));
    const provider = keyboard ? await ui.select('Choose a provider', Object.entries(PRESETS).map(([value, preset]) => ({ value, label: preset.label, description: preset.baseUrl })), { initial: 'rodas' }) : await inputDefault(ui, 'Provider', 'rodas');
    if (provider === null) throw new Error('Setup cancelled.');
    const presetName = Object.keys(PRESETS)[Number(provider) - 1] || provider;
    const preset = Object.hasOwn(PRESETS, presetName) ? PRESETS[presetName] : null;
    if (!preset) throw new Error('Choose rodas, openai, anthropic, gemini, or custom.');
    name = await inputDefault(ui, 'Provider profile name', flags.profile || presetName);
    if (!/^[a-zA-Z0-9_-]{1,48}$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) throw new Error('Profile name must use 1–48 letters, numbers, dashes, or underscores.');
    const previous = Object.hasOwn(config.profiles, name) ? config.profiles[name] : {};
    const profile = { ...preset, ...previous };
    profile.baseUrl = await inputDefault(ui, 'API base URL', flags['base-url'] || profile.baseUrl);
    const protocol = keyboard ? await ui.select('API protocol', PROTOCOLS.map(value => ({ value, label: value, description: value === 'responses' ? 'OpenAI Responses, including Rodas Router routes' : value === 'messages' ? 'Anthropic Messages' : value === 'gemini-interactions' ? 'Google Gemini Interactions (native)' : value === 'gemini' ? 'Google Gemini generateContent (native)' : 'OpenAI Chat Completions' })), { initial: flags.protocol || profile.protocol }) : await inputDefault(ui, `Protocol (${PROTOCOLS.join(' / ')})`, flags.protocol || profile.protocol);
    if (protocol === null) throw new Error('Setup cancelled.');
    profile.protocol = PROTOCOLS[Number(protocol) - 1] || protocol;
    validateProfile(profile);
    const draft = { ...config, profiles: { ...config.profiles, [name]: profile }, activeProfile: name };
    Object.defineProperty(draft, 'credentials', { value: structuredClone(credentialStore(config)), configurable: true });
    const names = savedKeys(draft, name).map(entry => entry.name);
    if (names.length) ui.info(`Saved keys: ${names.join(', ')}. Enter keeps them.`);
    if (process.env.RODAS_API_KEY || process.env[profile.apiKeyEnv]) ui.info('An environment API key is available; you can keep using it by pressing Enter.');
    if (await promptKey(draft, name, ui, undefined, { optional: true })) {
      while (await confirm(ui, 'Add another API key for this provider?')) await promptKey(draft, name, ui);
    }
    let resolved = withCredentials(draft, name);
    profile.authMode = credentialCandidates(resolved).some(entry => entry.key) ? 'key' : 'none';
    if (profile.authMode === 'none') ui.info('No API key selected. Continuing with a keyless endpoint.');
    ui.startSpinner('Discovering models');
    let models = [];
    try {
      models = await discover(resolved); retainModelContexts(profile, models); ui.stopSpinner();
      if (!keyboard) {
        models.slice(0, 30).forEach((model, index) => ui.info(`${index + 1}. ${model.id}`));
        if (models.length > 30) ui.info(`… ${models.length} models; type any model ID or use /model later.`);
      }
    } catch (error) { ui.stopSpinner(); ui.info(`Model discovery unavailable: ${error.message}`); }
    finally { ui.stopSpinner(); }
    const selected = keyboard ? await ui.select('Choose a model', [...new Map([...models, ...(profile.model ? [{ id: profile.model }] : []), ...(flags.model ? [{ id: flags.model }] : [])].map(model => [model.id, { value: model.id, label: model.id, description: `${name} · ${profile.protocol}` }])).values()], { initial: flags.model || profile.model || models[0]?.id, allowCustom: true, placeholder: 'Search models, or type a model ID / router alias' }) : await inputDefault(ui, 'Model ID, router alias, or number', flags.model || profile.model || models[0]?.id || '');
    if (selected === null) throw new Error('Setup cancelled. No setup changes were saved.');
    profile.model = !keyboard && /^\d+$/.test(selected) && models[Number(selected) - 1] ? models[Number(selected) - 1].id : selected;
    if (!profile.model) throw new Error('A model ID is required. No setup changes were saved.');
    if (keyboard && ui.multiselect && models.length) {
      const ids = [...new Set([...models.map(model => model.id), profile.model])];
      const checked = await ui.multiselect('Models shown for ' + name, ids.map(value => ({ value, label: value })), { checked: profile.enabledModels || ids });
      if (checked === null) throw new Error('Setup cancelled. No setup changes were saved.');
      profile.enabledModels = checked; profile.knownModels = ids;
    }
    await saveCredentials(draft); await saveConfig(draft);
    config.profiles = draft.profiles; config.activeProfile = name;
    Object.defineProperty(config, 'credentials', { value: draft.credentials, configurable: true });
    ui.line(); ui.info(`Saved provider ${name} to ${configPath()}`);
    if (!await confirm(ui, 'Add another provider?')) break;
    flags = {};
  }
  ui.info('Ready. Use /model to choose models across all your providers.');
  return name;
}
export async function manageKeys(config, name, args, ui) {
  if (!Object.hasOwn(config.profiles, name)) throw new Error(`Unknown profile: ${name}`);
  const [action = 'list', keyName, ...extra] = args;
  if (extra.length) throw new Error('API keys must be entered at the hidden prompt, never as command arguments.');
  if (action === 'list') {
    const entries = savedKeys(config, name); ui.info(`API keys for ${name}:`);
    entries.forEach(entry => ui.info(`${entry.name === config.profiles[name].activeKey ? '●' : '○'} ${entry.name}`));
    if (!entries.length) ui.info('No saved keys. Run rodas keys add to paste one.');
    const env = config.profiles[name].apiKeyEnv;
    if (process.env.RODAS_API_KEY) ui.info('RODAS_API_KEY is set and overrides saved keys unless --key is specified.');
    else if (env && process.env[env]) ui.info(`${env} is available as an environment fallback.`);
    return;
  }
  if (action === 'add') {
    if (keyName) validateKeyName(keyName);
    ui.info('The API key is stored locally, unencrypted, in credentials.json.');
    await promptKey(config, name, ui, keyName);
  } else if (action === 'use') {
    if (!savedKeys(config, name).some(entry => entry.name === keyName)) throw new Error(`Unknown key name: ${keyName || '(missing)'}`);
    config.profiles[name].activeKey = keyName; config.profiles[name].authMode = 'key';
  } else if (action === 'remove') {
    const entries = savedKeys(config, name);
    if (!entries.some(entry => entry.name === keyName)) throw new Error(`Unknown key name: ${keyName || '(missing)'}`);
    credentialStore(config).profiles[name] = entries.filter(entry => entry.name !== keyName);
    if (config.profiles[name].activeKey === keyName) {
      const next = savedKeys(config, name)[0];
      if (next) config.profiles[name].activeKey = next.name; else delete config.profiles[name].activeKey;
    }
  } else throw new Error('Usage: rodas keys [list | add [name] | use <name> | remove <name>] [--profile <provider>]');
  await saveCredentials(config); await saveConfig(config);
  ui.info(action === 'add' ? `Key saved for ${name}.` : action === 'use' ? `Default key for ${name}: ${keyName}` : `Removed ${keyName} from ${name}.`);
}
export async function removeProvider(config, name, ui, { current } = {}) {
  if (!name || !Object.hasOwn(config.profiles, name)) throw new Error('Choose an existing provider: /provider remove <name>.');
  const remaining = Object.keys(config.profiles).filter(item => item !== name);
  if (!remaining.length) throw new Error('Add another provider with /setup before removing the last provider.');
  const fallback = config.activeProfile !== name ? config.activeProfile : remaining.find(item => config.profiles[item].model) || remaining[0];
  if (current === name && !config.profiles[fallback].model) throw new Error('Configure a model on another provider before removing the current provider.');
  if (!await confirm(ui, 'Remove provider ' + name + ' and its saved API keys? Saved conversations will be kept.')) return false;
  const draft = { ...config, profiles: { ...config.profiles }, activeProfile: fallback };
  delete draft.profiles[name];
  Object.defineProperty(draft, 'credentials', { value: structuredClone(credentialStore(config)), configurable: true });
  delete draft.credentials.profiles[name];
  await saveConfig(draft); await saveCredentials(draft);
  config.profiles = draft.profiles; config.activeProfile = draft.activeProfile;
  Object.defineProperty(config, 'credentials', { value: draft.credentials, configurable: true });
  ui.info('Removed provider ' + name + ' and its saved API keys. Saved conversations were kept.');
  return true;
}
