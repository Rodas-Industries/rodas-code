import { readFile, mkdir, writeFile, rename, chmod, open, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateReasoningConfig } from './reasoning-config.mjs';
import { contextMetadata } from './model-context.mjs';
import { migrateDocument } from './migrations.mjs';

export const VERSION = '0.9.9.4';
export const CODEX_COMPATIBILITY_VERSION = '0.150.0';
export const DEFAULT_MAX_STEPS = 30;
export const DEFAULT_MAX_RETRIES = 5;
export function validateMaxRetries(value) {
  if (!Number.isInteger(value) || value < 0 || value > 20) throw new Error('maxRetries must be an integer from 0 to 20.');
  return value;
}
export function validateMaxSteps(value, label = 'maxSteps') {
  if (!Number.isInteger(value) || value < 1 || value > 1000) throw new Error(`${label} must be an integer from 1 to 1000.`);
  return value;
}
export const resolveMaxSteps = (config, override) => validateMaxSteps(override === undefined ? config.maxSteps ?? DEFAULT_MAX_STEPS : Number(override), override === undefined ? 'maxSteps' : '--max-steps');
export const PROTOCOLS = ['responses', 'messages', 'chat-completions', 'gemini-interactions', 'gemini'];
export function modelProtocol(profile, model = profile.model) {
  return Object.hasOwn(profile.modelProtocols || {}, model) ? profile.modelProtocols[model] : profile.protocol;
}
export function setModelProtocol(profile, model, protocol) {
  if (typeof model !== 'string' || !model.trim() || model.length > 512) throw new Error('Select a valid model first.');
  if (protocol !== 'default' && !PROTOCOLS.includes(protocol)) throw new Error('Protocol must be default, ' + PROTOCOLS.join(', ') + '.');
  const modelProtocols = Object.assign(Object.create(null), profile.modelProtocols || {});
  if (protocol === 'default') delete modelProtocols[model];
  else modelProtocols[model] = protocol;
  const next = { ...profile, modelProtocols };
  validateProfile(next);
  validateProfile({ ...next, model, protocol: modelProtocol(next, model) });
  return next;
}
export const PRESETS = {
  rodas: { label: 'Rodas Router', baseUrl: 'https://rodasrouter.xyz/v1', protocol: 'responses', apiKeyEnv: 'ROUTER_API_KEY' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', protocol: 'responses', apiKeyEnv: 'OPENAI_API_KEY' },
  anthropic: { label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', protocol: 'messages', apiKeyEnv: 'ANTHROPIC_API_KEY' },
  gemini: { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', protocol: 'gemini-interactions', apiKeyEnv: 'GEMINI_API_KEY' },
  custom: { label: 'Custom endpoint', baseUrl: 'http://127.0.0.1:8080/v1', protocol: 'chat-completions', apiKeyEnv: 'AI_API_KEY' },
};
export const dataDir = () => process.env.RODAS_HOME || join(homedir(), '.rodas');
export const configPath = () => join(dataDir(), 'config.json');
export const credentialsPath = () => join(dataDir(), 'credentials.json');
const PROFILE_KEYS = Symbol('profileKeys');
export const defaults = () => ({ version: 1, activeProfile: 'rodas', profiles: { rodas: { ...PRESETS.rodas, model: '' } } });
export async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' && fallback !== undefined) return fallback; throw new Error(`Cannot read ${path}: ${error instanceof SyntaxError ? 'invalid JSON' : error.message}`); }
}
const pendingJsonWrites = new Map();
export async function atomicJson(path, data) {
  const serialized = JSON.stringify(data, null, 2) + '\n';
  const previous = pendingJsonWrites.get(path) || Promise.resolve();
  const pending = previous.catch(() => {}).then(() => writeAtomicJson(path, serialized));
  pendingJsonWrites.set(path, pending);
  try { await pending; } finally { if (pendingJsonWrites.get(path) === pending) pendingJsonWrites.delete(path); }
}
async function writeAtomicJson(path, serialized) {
  const { dirname } = await import('node:path');
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try { await handle.writeFile(serialized); await handle.sync(); } finally { await handle.close(); }
    for (let attempt = 0; ; attempt++) {
      try { await rename(temporary, path); break; }
      catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 5) throw error;
        await new Promise(resolve => setTimeout(resolve, 10 * 2 ** attempt));
      }
    }
  } finally { await rm(temporary, { force: true }); }
  if (process.platform !== 'win32') await chmod(path, 0o600);
}
export async function loadConfig() {
  const config = await migrateDocument(configPath(), await readJson(configPath(), defaults()), value => {
    if (value.version !== 1 || !value.profiles || Array.isArray(value.profiles) || typeof value.profiles !== 'object') throw new Error(`Invalid configuration in ${configPath()}`);
  });
  if (config.version !== 1 || !config.profiles || Array.isArray(config.profiles) || typeof config.profiles !== 'object') throw new Error(`Invalid configuration in ${configPath()}`);
  if (!Object.hasOwn(config.profiles, config.activeProfile)) config.activeProfile = Object.keys(config.profiles)[0] || null;
  const profileErrors = {};
  for (const [name, profile] of Object.entries(config.profiles)) { try { validateProfile(profile); } catch (error) { profileErrors[name] = error.message; } }
  Object.defineProperty(config, 'profileErrors', { value: profileErrors, configurable: true });
  const credentials = await readJson(credentialsPath(), { version: 1, profiles: {} });
  if (config.maxSteps !== undefined) validateMaxSteps(config.maxSteps);
  if (credentials.version !== 1 || !credentials.profiles || Array.isArray(credentials.profiles) || typeof credentials.profiles !== 'object') throw new Error(`Invalid credentials file: ${credentialsPath()}`);
  for (const entries of Object.values(credentials.profiles)) {
    if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry.name !== 'string' || typeof entry.value !== 'string' || !entry.value)) throw new Error(`Invalid credentials file: ${credentialsPath()}`);
  }
  Object.defineProperty(config, 'credentials', { value: credentials, configurable: true });
  return config;
}
export const saveConfig = config => atomicJson(configPath(), config);
export function credentialStore(config) {
  if (!config.credentials) Object.defineProperty(config, 'credentials', { value: { version: 1, profiles: {} }, configurable: true });
  return config.credentials;
}
export const saveCredentials = config => atomicJson(credentialsPath(), credentialStore(config));
export function savedKeys(config, name) {
  const profiles = credentialStore(config).profiles;
  return Object.hasOwn(profiles, name) ? profiles[name] : [];
}
export function validateKeyName(name) {
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(name)) throw new Error('Key names must use 1–48 letters, numbers, dashes, or underscores.');
}
export function upsertKey(config, profileName, name, value) {
  validateKeyName(name);
  if (!Object.hasOwn(config.profiles, profileName)) throw new Error(`Unknown profile: ${profileName}`);
  value = value.trim();
  if (!value || /\s/.test(value)) throw new Error('An API key must be nonempty and contain no whitespace.');
  const entries = savedKeys(config, profileName);
  const duplicate = entries.find(entry => entry.value === value && entry.name !== name);
  if (duplicate) throw new Error(`This API key is already saved as ${duplicate.name}.`);
  credentialStore(config).profiles[profileName] = [...entries.filter(entry => entry.name !== name), { name, value }];
  config.profiles[profileName].activeKey ||= name;
  config.profiles[profileName].authMode = 'key';
}
export function withCredentials(config, name, profile = config.profiles[name]) {
  return { ignoreGlobalKey: name !== config.activeProfile, ...profile, name, [PROFILE_KEYS]: savedKeys(config, name).map(entry => ({ ...entry })) };
}
export function credentialCandidates(profile) {
  const keys = profile[PROFILE_KEYS] || [];
  if (profile.keyOverride) {
    const entry = keys.find(entry => entry.name === profile.keyOverride);
    if (!entry) throw new Error(`Unknown saved key ${profile.keyOverride} for ${profile.name}. Use rodas keys --profile ${profile.name}.`);
    return [{ name: entry.name, key: entry.value }];
  }
  if (!profile.ignoreGlobalKey && process.env.RODAS_API_KEY) return [{ name: 'RODAS_API_KEY (environment)', key: process.env.RODAS_API_KEY }];
  const active = keys.find(entry => entry.name === profile.activeKey);
  const ordered = active ? [active, ...keys.filter(entry => entry !== active)] : keys;
  const candidates = ordered.map(entry => ({ name: entry.name, key: entry.value }));
  const envKey = profile.apiKeyEnv && process.env[profile.apiKeyEnv];
  if (envKey && !candidates.some(entry => entry.key === envKey)) candidates.push({ name: `${profile.apiKeyEnv} (environment)`, key: envKey });
  return candidates.length ? candidates : [{ name: 'no key', key: '' }];
}
export function needsSetup(profile) {
  const customAuth = Object.keys(profile.headers || {}).some(key => /^(authorization|x-api-key|x-goog-api-key)$/i.test(key));
  return !profile.model || (profile.authMode !== 'none' && !customAuth && !credentialCandidates(profile).some(entry => entry.key));
}

export const runtimeCredentials = profile => credentialCandidates(profile).map(candidate => ({ ...candidate }));
export function withRuntimeCredentials(profile, candidates) {
  if (candidates === undefined) return profile;
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > 100 || candidates.some(item => !item || typeof item.name !== 'string' || typeof item.key !== 'string')) throw new Error('Invalid runtime credentials.');
  return { ...profile, ignoreGlobalKey: true, apiKeyEnv: undefined, keyOverride: undefined, activeKey: candidates[0].name, [PROFILE_KEYS]: candidates.map(item => ({ name: item.name, value: item.key })) };
}
export function validateProfile(profile) {
  if (profile.modelProtocols !== undefined && (!profile.modelProtocols || typeof profile.modelProtocols !== 'object' || Array.isArray(profile.modelProtocols) || Object.entries(profile.modelProtocols).some(([model, protocol]) => !model.trim() || model.length > 512 || !PROTOCOLS.includes(protocol)))) throw new Error('modelProtocols must map model IDs to supported API protocols.');
  if (profile.maxRetries !== undefined) validateMaxRetries(profile.maxRetries);
  if (profile.routerAccount !== undefined && typeof profile.routerAccount !== 'boolean') throw new Error('routerAccount must be true, false, or auto.');
  validateReasoningConfig(profile);
  if (profile.clientIdentity !== undefined && !['auto', 'rodas', 'codex', 'claude-code'].includes(profile.clientIdentity)) throw new Error('clientIdentity must be auto, rodas, codex, or claude-code.');
  if (profile.userAgent !== undefined && (typeof profile.userAgent !== 'string' || !/^[\x20-\x7e]{1,512}$/.test(profile.userAgent) || !profile.userAgent.trim())) throw new Error('userAgent must contain 1 to 512 printable ASCII characters. Use default to reset it.');
  for (const key of ['enabledModels', 'knownModels']) if (profile[key] !== undefined && (!Array.isArray(profile[key]) || profile[key].some(id => typeof id !== 'string' || !id.trim()))) throw new Error(key + ' must be a list of model IDs.');
  if (!PROTOCOLS.includes(profile.protocol)) throw new Error(`Protocol must be ${PROTOCOLS.join(', ')}.`);
  let url;
  try { url = new URL(profile.baseUrl); } catch { throw new Error('API URL must be an absolute http(s) URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('API URL must use http(s), without credentials, query, or fragment.');
  if (profile.maxTokens !== undefined && (!Number.isInteger(profile.maxTokens) || profile.maxTokens < 1)) throw new Error('maxTokens must be a positive integer.');
  if (profile.contextWindow !== undefined && (!Number.isInteger(profile.contextWindow) || profile.contextWindow < 4096)) throw new Error('contextWindow must be an integer of at least 4096 tokens.');
  if (profile.modelContexts !== undefined && (!profile.modelContexts || Array.isArray(profile.modelContexts) || typeof profile.modelContexts !== 'object' || Object.entries(profile.modelContexts).some(([id, limits]) => !id || id.length > 512 || !limits || typeof limits !== 'object' || Array.isArray(limits) || !contextMetadata(limits) || Object.entries(limits).some(([key, value]) => !['contextWindow', 'inputTokenLimit', 'outputTokenLimit'].includes(key) || !Number.isSafeInteger(value) || value < 4096 || value > 100000000)))) throw new Error('Invalid discovered model context limits.');
  if (profile.contextWindow !== undefined && (profile.maxTokens || 8192) >= profile.contextWindow) throw new Error('maxTokens must be smaller than contextWindow (default output reservation: 8192).');
  if (profile.requestTimeoutMs !== undefined && (!Number.isInteger(profile.requestTimeoutMs) || profile.requestTimeoutMs < 1000 || profile.requestTimeoutMs > 3600000)) throw new Error('requestTimeoutMs must be an integer between 1000 and 3600000.');
  if (profile.apiKeyEnv !== undefined && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(profile.apiKeyEnv)) throw new Error('apiKeyEnv must be an environment variable name, not an API key.');
  if (profile.model !== undefined && typeof profile.model !== 'string') throw new Error('model must be a string.');
  if (profile.thinkingBudget !== undefined && (!Number.isInteger(profile.thinkingBudget) || profile.thinkingBudget < -1 || profile.thinkingBudget > 32768)) throw new Error('thinkingBudget must be an integer between -1 (automatic) and 32768.');
  if (profile.thinkingBudget !== undefined && profile.protocol !== 'gemini') throw new Error('thinkingBudget requires the gemini generateContent protocol.');
  return profile;
}
export function endpoint(baseUrl, route) {
  const url = baseUrl.replace(/\/+$/, '');
  const suffixes = ['/chat/completions', '/responses', '/messages', '/models'];
  const suffix = suffixes.find(value => url.endsWith(value));
  const base = suffix ? url.slice(0, -suffix.length) : url;
  const parsed = new URL(base);
  return `${parsed.pathname === '/' || !parsed.pathname ? base + '/v1' : base}/${route}`;
}
export function resolveProfile(config, flags = {}) {
  const requestedModel = flags.model || process.env.RODAS_MODEL;
  const slash = requestedModel?.indexOf('/') ?? -1;
  const modelProvider = slash > 0 && !flags.profile && Object.hasOwn(config.profiles, requestedModel.slice(0, slash)) ? requestedModel.slice(0, slash) : null;
  const name = flags.profile || modelProvider || config.activeProfile;
  if (!Object.hasOwn(config.profiles, name)) throw new Error(`Unknown profile: ${name}. Run rodas setup.`);
  const profile = { ...config.profiles[name] };
  for (const [flag, key] of [['base-url', 'baseUrl'], ['model', 'model'], ['protocol', 'protocol']]) if (flags[flag]) profile[key] = flags[flag];
  if (process.env.RODAS_BASE_URL && !flags['base-url']) profile.baseUrl = process.env.RODAS_BASE_URL;
  if (process.env.RODAS_MODEL && !flags.model) profile.model = process.env.RODAS_MODEL;
  if (modelProvider) profile.model = requestedModel.slice(slash + 1);
  if (!flags.protocol) profile.protocol = modelProtocol(profile);
  validateProfile(profile);
  if (flags.key) profile.keyOverride = flags.key;
  return withCredentials(config, name, { ...profile, ignoreGlobalKey: false });
}
export function clientIdentity(profile) {
  if (profile.clientIdentity && profile.clientIdentity !== 'auto') return profile.clientIdentity;
  let hostname;
  try { hostname = new URL(profile.baseUrl).hostname.toLowerCase(); } catch { return 'rodas'; }
  if (!['rodasrouter.xyz', 'www.rodasrouter.xyz'].includes(hostname)) return 'rodas';
  return profile.protocol === 'responses' ? 'codex' : profile.protocol === 'messages' ? 'claude-code' : 'rodas';
}
export function headers(profile, key = credentialCandidates(profile)[0].key) {
  const identity = clientIdentity(profile);
  const agent = identity === 'codex' ? `codex_cli_rs/${CODEX_COMPATIBILITY_VERSION} (rodas-cli/${VERSION})` : identity === 'claude-code' ? `claude-cli/${VERSION} (rodas-cli)` : `rodas-cli/${VERSION}`;
  const result = { 'Content-Type': 'application/json', 'User-Agent': profile.userAgent || agent, ...(identity === 'codex' ? { originator: 'codex_cli_rs' } : {}) };
  for (const [name, value] of Object.entries(profile.headers || {})) {
    for (const existing of Object.keys(result)) if (existing.toLowerCase() === name.toLowerCase()) delete result[existing];
    result[name] = value;
  }
  if (key) for (const name of Object.keys(result)) if (/^(authorization|x-api-key|x-goog-api-key)$/i.test(name)) delete result[name];
  if (profile.protocol === 'messages') { result['anthropic-version'] = '2023-06-01'; if (key) result['x-api-key'] = key; }
  else if (['gemini', 'gemini-interactions'].includes(profile.protocol)) {
    if (key) result['x-goog-api-key'] = key;
    if (profile.protocol === 'gemini-interactions' && !Object.keys(result).some(name => name.toLowerCase() === 'api-revision')) result['Api-Revision'] = '2026-05-20';
  }
  else if (key) result.Authorization = `Bearer ${key}`;
  return result;
}
