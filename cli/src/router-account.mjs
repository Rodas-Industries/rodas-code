import { createHash } from 'node:crypto';
import { credentialCandidates, endpoint, headers, PRESETS } from './config.mjs';
import { width, clip } from './terminal.mjs';

const scopes = ['account', 'group', 'profile'];
const amount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const credits = value => new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(value);

export function isRouterProfile(profile) {
  if (typeof profile.routerAccount === 'boolean') return profile.routerAccount;
  try {
    return ['rodasrouter.xyz', 'www.rodasrouter.xyz'].includes(new URL(profile.baseUrl).hostname.toLowerCase()) || profile.label === PRESETS.rodas.label;
  } catch { return false; }
}

export function parseRouterAccount(body) {
  if (!body || body.object !== 'account' || typeof body.creditsEnabled !== 'boolean' || !amount(body.balance)) throw new Error('Invalid account response');
  const result = { creditsEnabled: body.creditsEnabled, balance: body.balance, quota: {} };
  for (const field of ['reservedCredits', 'availableBalance']) if (amount(body[field])) result[field] = body[field];
  if (body.key && typeof body.key === 'object') {
    result.key = {};
    for (const field of ['creditLimit', 'creditsUsed', 'reservedCredits', 'creditsRemaining']) if (body.key[field] === null || amount(body.key[field])) result.key[field] = body.key[field];
  }
  for (const scope of scopes) {
    if (!body.quota?.[scope]) continue;
    result.quota[scope] = {};
    for (const period of ['rpm', 'rph']) {
      const bucket = body.quota[scope][period];
      if (!bucket || !Number.isSafeInteger(bucket.limit) || bucket.limit < 0 || !Number.isSafeInteger(bucket.used) || bucket.used < 0) continue;
      if (bucket.limit && (!Number.isSafeInteger(bucket.remaining) || bucket.remaining < 0 || bucket.remaining > bucket.limit)) continue;
      result.quota[scope][period] = { limit: bucket.limit, used: bucket.used, remaining: bucket.limit ? bucket.remaining : null, retryAfter: amount(bucket.retryAfter) ? bucket.retryAfter : 0 };
    }
  }
  return result;
}

function quotaLabel(data, period) {
  const buckets = scopes.flatMap(scope => data.quota[scope]?.[period] ? [data.quota[scope][period]] : []);
  if (!buckets.length) return period.toUpperCase() + ' ?';
  const limited = buckets.filter(bucket => bucket.limit).sort((a, b) => a.remaining - b.remaining || a.limit - b.limit);
  const bucket = limited[0];
  return period.toUpperCase() + ' ' + (bucket ? bucket.remaining.toLocaleString('en-US') + '/' + bucket.limit.toLocaleString('en-US') + ' left' : '∞');
}

export function routerAccountHud(state, columns = 80) {
  if (!state || state.status === 'disabled') return [];
  const room = Math.max(1, columns);
  if (!state.data) return [clip('Router: ' + (state.message || 'checking balance & limits…'), room)];
  const data = state.data;
  const balance = data.creditsEnabled ? 'Balance ' + credits(data.availableBalance ?? data.balance) + ' cr' + (data.reservedCredits ? ' available' : '') : 'Credits off';
  let limits = [quotaLabel(data, 'rpm'), quotaLabel(data, 'rph')].join(' · ');
  const stale = state.status === 'error' ? ' · stale' : '';
  const key = data.creditsEnabled && amount(data.key?.creditsRemaining) ? ' · Key ' + credits(data.key.creditsRemaining) + ' cr left' : '';
  const full = balance + key + ' · ' + limits + stale;
  if (width(full) <= room) return [full];
  if (width(limits) > room) limits = limits.replaceAll(' left', '');
  if (width(limits) > room) limits = limits.replace(/[/][\d,]+/g, '');
  return [clip(balance + stale + key, room), clip(limits, room)];
}

export function routerAccountDetails(state) {
  if (!state || state.status === 'disabled') return '';
  const label = state.keyName ? 'Router account (' + state.keyName + ')' : 'Router account';
  if (!state.data) return label + ': ' + (state.message || 'checking balance & limits…');
  const data = state.data;
  const lines = [label + (state.status === 'error' ? ' · stale: ' + state.message : ''), 'Credits: ' + (data.creditsEnabled ? 'enabled' : 'disabled') + ' · balance ' + credits(data.balance) + ' cr'];
  if (amount(data.availableBalance)) lines.push('Available ' + credits(data.availableBalance) + ' cr · reserved ' + credits(data.reservedCredits ?? 0) + ' cr');
  if (data.creditsEnabled && amount(data.key?.creditLimit)) lines.push('Key cap ' + credits(data.key.creditLimit) + ' cr' + (amount(data.key.creditsUsed) ? ' · spent ' + credits(data.key.creditsUsed) + ' cr' : '') + (amount(data.key.creditsRemaining) ? ' · available ' + credits(data.key.creditsRemaining) + ' cr' : ''));
  for (const scope of scopes) {
    for (const period of ['rpm', 'rph']) {
      const bucket = data.quota[scope]?.[period];
      if (bucket) lines.push(scope + ' ' + period.toUpperCase() + ': ' + bucket.used + ' used · ' + (bucket.limit ? bucket.remaining + '/' + bucket.limit + ' remaining' : 'unlimited') + (bucket.retryAfter ? ' · retry in ' + Math.ceil(bucket.retryAfter) + 's' : ''));
    }
  }
  lines.push('Personal rolling request windows; site-wide and model-specific limits are not included.');
  if (state.updatedAt) lines.push('Checked ' + new Date(state.updatedAt).toISOString());
  return lines.join('\n');
}

export class RouterAccount {
  constructor({ fetcher = fetch, now = Date.now, intervalMs = 30000, timeoutMs = 4000, onChange = () => {} } = {}) {
    this.fetcher = fetcher; this.now = now; this.intervalMs = intervalMs; this.timeoutMs = timeoutMs; this.onChange = onChange;
    this.state = { status: 'disabled' }; this.nextAt = 0; this.failures = 0;
  }
  setProfile(profile, { keyName } = {}) {
    if (this.closed) return;
    const enabled = isRouterProfile(profile);
    const candidates = enabled ? credentialCandidates(profile) : [];
    const candidate = candidates.find(item => item.name === keyName) || candidates[0] || {};
    const auth = enabled ? headers(profile, candidate.key) : {};
    if (candidate.key) {
      for (const name of Object.keys(auth)) if (/^(authorization|x-api-key|x-goog-api-key)$/i.test(name)) delete auth[name];
      auth.Authorization = 'Bearer ' + candidate.key;
    }
    const url = enabled ? endpoint(profile.baseUrl, 'account') : '';
    const identity = createHash('sha256').update(JSON.stringify([url, profile.name, profile.protocol, candidate.name, auth])).digest('hex');
    if (identity === this.identity) return;
    this.identity = identity; this.controller?.abort(); clearTimeout(this.timer); this.pending = undefined;
    this.auth = auth; this.url = url; this.nextAt = 0; this.failures = 0; this.blocked = false; this.again = false;
    const hasAuth = Object.entries(auth).some(([name, value]) => /^(authorization|x-api-key)$/i.test(name) && value);
    this.state = { status: enabled ? hasAuth ? 'loading' : 'error' : 'disabled', ...(enabled ? { keyName: candidate.name, message: hasAuth ? 'checking balance & limits…' : 'API key required' } : {}) };
    this.onChange();
    if (enabled && hasAuth) void this.refresh();
  }
  refresh({ force = false } = {}) {
    if (this.closed || !this.url || this.state.status === 'disabled' || this.state.message === 'API key required') return Promise.resolve();
    if (this.pending) { if (force && !this.blocked) this.again = true; return this.pending; }
    if (this.now() < this.nextAt && (!force || this.blocked)) { this.scheduleRefresh(); return Promise.resolve(); }
    clearTimeout(this.timer);
    const identity = this.identity, controller = this.controller = new AbortController();
    this.pending = this.request(identity, controller).finally(() => {
      if (this.identity !== identity || this.controller !== controller || this.closed) return;
      this.pending = undefined;
      if (this.again && !this.blocked) { this.again = false; this.nextAt = 0; }
      this.scheduleRefresh();
    });
    return this.pending;
  }
  scheduleRefresh() {
    clearTimeout(this.timer);
    if (this.closed) return;
    this.timer = setTimeout(() => { void this.refresh(); }, Math.max(1, this.nextAt - this.now()));
    this.timer.unref?.();
  }
  async request(identity, controller) {
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs); timeout.unref?.();
    let delay = this.intervalMs;
    try {
      const response = await this.fetcher(this.url, { method: 'GET', headers: this.auth, signal: controller.signal, redirect: 'error', cache: 'no-store' });
      if (!response.ok) {
        const retryHeader = response.headers.get('retry-after');
        const retry = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : Math.max(0, (Date.parse(retryHeader) - this.now()) / 1000);
        delay = response.status === 429 && retry > 0 ? Math.min(600000, Math.max(this.intervalMs, retry * 1000)) : delay;
        let code;
        if (response.status === 403) { try { code = (await response.json()).error?.code; } catch {} }
        else await response.body?.cancel();
        const error = new Error('Account request failed'); error.status = response.status; error.code = code; throw error;
      }
      const body = parseRouterAccount(await response.json());
      controller.signal.throwIfAborted();
      if (this.identity !== identity || this.controller !== controller || this.closed) return;
      this.failures = 0; this.blocked = false;
      this.state = { status: 'ready', keyName: this.state.keyName, data: body, updatedAt: this.now() };
    } catch (error) {
      if (this.identity !== identity || this.controller !== controller || this.closed) return;
      const status = error.status;
      const message = status === 401 ? 'API key rejected' : status === 403 ? error.code === 'account_key_required' ? 'account API key required; shared keys have no wallet' : 'enable account_read for this API key' : [404, 405].includes(status) ? 'balance endpoint unavailable on this router' : status === 429 ? 'account check rate limited' : controller.signal.aborted ? 'account check timed out' : 'balance & limits unavailable';
      this.blocked = [401, 403, 404, 405, 429].includes(status);
      this.failures++;
      delay = Math.max(delay, [401, 403, 404, 405].includes(status) ? 300000 : Math.min(300000, this.intervalMs * 2 ** Math.min(4, this.failures - 1)));
      const data = [401, 403, 404, 405].includes(status) ? undefined : this.state.data;
      this.state = { status: 'error', keyName: this.state.keyName, message, ...(data ? { data, updatedAt: this.state.updatedAt } : {}) };
    } finally {
      clearTimeout(timeout);
      if (this.identity === identity && this.controller === controller && !this.closed) { this.nextAt = this.now() + delay; this.onChange(); }
    }
  }
  close() {
    this.closed = true; clearTimeout(this.timer); this.controller?.abort(); this.auth = undefined; this.identity = undefined;
  }
}
