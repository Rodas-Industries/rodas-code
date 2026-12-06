import { PROTOCOLS, modelProtocol, setModelProtocol, saveConfig } from './config.mjs';

export async function manageProtocol(config, profile, ui, action = '') {
  const saved = config.profiles[profile.name];
  if (action === 'status') {
    ui.info(profile.name + ' / ' + profile.model + ' · ' + profile.protocol + ' · ' + (Object.hasOwn(saved.modelProtocols || {}, profile.model) ? 'model override' : 'provider default: ' + saved.protocol));
    return profile;
  }
  const chosen = action || await ui.select('API protocol · ' + profile.name + ' / ' + profile.model, [
    { value: 'default', label: 'Provider default', description: saved.protocol },
    ...PROTOCOLS.map(value => ({ value, label: value })),
  ], { initial: saved.modelProtocols?.[profile.model] || 'default' });
  if (chosen == null) return profile;
  const next = setModelProtocol(saved, profile.model, chosen);
  const nextProfile = { ...profile, modelProtocols: next.modelProtocols, protocol: modelProtocol(next, profile.model) };
  const updated = { ...config, profiles: { ...config.profiles, [profile.name]: next } };
  await saveConfig(updated);
  config.profiles[profile.name] = next;
  ui.info('API protocol: ' + nextProfile.protocol + ' · saved for ' + profile.name + ' / ' + profile.model);
  return nextProfile;
}
