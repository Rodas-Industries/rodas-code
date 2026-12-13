import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config, updates } from './engine.mjs';
export const DESKTOP_UPDATE_INTERVAL_MS = 15 * 60 * 1000;
const trusted = value => {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname)) throw new Error('Untrusted update URL.');
  return url.href;
};
async function download(url, fetcher, limit) {
  for (let redirects = 0; redirects < 6; redirects++) {
    const response = await fetcher(trusted(url), { redirect: 'manual', signal: AbortSignal.timeout(30000), headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'rodas-desktop/' + config.VERSION } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location'); await response.body?.cancel();
      if (!location) throw new Error('Update redirect has no destination.');
      url = new URL(location, url).href; continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error('GitHub update request failed (HTTP ' + response.status + ').'); }
    if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('Update exceeds size limit.'); }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) { await response.body?.cancel().catch(() => {}); throw new Error('Update exceeds size limit.'); }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw new Error('Too many update redirects.');
}
export class DesktopUpdates {
  constructor({ home, current = config.VERSION, fetcher = fetch, openInstaller, onChange = () => {}, now = Date.now }) {
    this.home = home; this.current = current; this.fetcher = fetcher; this.openInstaller = openInstaller; this.onChange = onChange; this.now = now;
    this.state = { status: 'idle', current, available: null, error: '' };
    this.intervalMs = DESKTOP_UPDATE_INTERVAL_MS;
  }
  changed() { this.onChange({ ...this.state }); }
  async check({ force = false } = {}) {
    if (this.pending) return this.pending;
    this.pending = this.checkNow(force).finally(() => { this.pending = null; });
    return this.pending;
  }
  async checkNow(force) {
    const path = join(this.home, 'desktop-updates.json');
    let cache;
    try { cache = await config.readJson(path, {}); } catch { cache = {}; }
    if (!cache || typeof cache !== 'object' || Array.isArray(cache)) cache = {};
    const age = this.now() - cache.checkedAt;
    if (!force && cache.current === this.current && Number.isFinite(age) && age >= 0 && age < this.intervalMs) {
      const available = cache.available && updates.newerVersion(cache.available.version, this.current) ? cache.available : null;
      this.state = { status: available ? 'available' : 'current', current: this.current, available, error: '' }; this.changed(); return this.state;
    }
    this.state.status = 'checking'; this.state.error = ''; this.changed();
    try {
      let selected;
      for (let page = 1; page <= 10; page++) {
        const bytes = await download(updates.RELEASES_URL + '?per_page=100&page=' + page, this.fetcher, 4 * 1024 * 1024);
        const releases = JSON.parse(bytes.toString());
        if (!Array.isArray(releases) || releases.length > 100) throw new Error('Invalid GitHub release list.');
        for (const release of releases) {
          if (release.draft || !updates.newerVersion(release.tag_name, this.current)) continue;
          if (updates.updateChannel(this.current) === 'stable' && (release.prerelease || !updates.stableVersion(release.tag_name))) continue;
          const version = release.tag_name.replace(/^v/, '');
          const name = 'Rodas-Desktop-' + version + '-Setup.exe';
          const asset = release.assets?.find(item => item.name === name);
          const sums = release.assets?.find(item => item.name === 'SHA256SUMS-desktop.txt');
          const base = 'https://github.com/' + updates.RELEASE_REPOSITORY + '/releases/download/' + release.tag_name + '/';
          if (!asset || asset.browser_download_url !== base + name) continue;
          const digest = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest || '')?.[1];
          if (!digest && sums?.browser_download_url !== base + 'SHA256SUMS-desktop.txt') continue;
          if (!selected || updates.newerVersion(version, selected.version)) selected = { version, name, url: asset.browser_download_url, digest: digest?.toLowerCase(), sums: sums?.browser_download_url };
        }
        if (releases.length < 100) break;
        if (page === 10) throw new Error('Release listing exceeds update limit.');
      }
      await config.atomicJson(path, { current: this.current, checkedAt: this.now(), available: selected || null });
      this.state = { status: selected ? 'available' : 'current', current: this.current, available: selected || null, error: '' };
    } catch (error) { this.state.status = 'error'; this.state.error = error.message; }
    this.changed(); return this.state;
  }
  async install() {
    if (this.installing) throw new Error('An update is already downloading.');
    this.installing = true;
    try {
      await this.check({ force: true });
      const release = this.state.available;
      if (this.state.status !== 'available' || !release) throw new Error('No verified Desktop update is available.');
      this.state.status = 'downloading'; this.changed();
      let digest = release.digest;
      if (!digest) {
        const sums = await download(release.sums, this.fetcher, 65536);
        digest = sums.toString().split(/\r?\n/).map(line => /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line)).find(match => match?.[2] === release.name)?.[1];
      }
      if (!digest) throw new Error('Desktop checksum is missing.');
      const bytes = await download(release.url, this.fetcher, 300 * 1024 * 1024);
      if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Desktop update checksum verification failed.');
      if (bytes[0] !== 77 || bytes[1] !== 90) throw new Error('Desktop update is not a Windows executable.');
      const directory = join(this.home, 'updates'); await mkdir(directory, { recursive: true });
      const path = join(directory, release.name); await writeFile(path, bytes);
      if (!this.openInstaller) throw new Error('Opening installers is unavailable in this environment.');
      await this.openInstaller(path);
      this.state.status = 'installing'; this.changed(); return this.state;
    } catch (error) { this.state.status = 'error'; this.state.error = error.message; this.changed(); throw error; }
    finally { this.installing = false; }
  }
}
