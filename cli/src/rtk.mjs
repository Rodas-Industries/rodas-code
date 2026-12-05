import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';

const exec = promisify(execFile);
let cached, checkedAt = 0;
export async function detectRtk({ refresh = false } = {}) {
  if (!refresh && cached && Date.now() - checkedAt < 60000) return cached;
  checkedAt = Date.now();
  cached = (async () => {
    try {
      const options = { cwd: tmpdir(), windowsHide: true, timeout: 2500, maxBuffer: 32000 };
      const version = await exec('rtk', ['--version'], options);
      await exec('rtk', ['gain', '--help'], options);
      return { available: true, version: version.stdout.trim().slice(0, 120) };
    } catch { return { available: false }; }
  })();
  return cached;
}
export function rtkInstallCommand(platform = process.platform) {
  if (platform === 'win32') return 'winget install --exact --id rtk-ai.rtk --accept-source-agreements --accept-package-agreements --disable-interactivity';
  if (platform === 'darwin') return 'brew install rtk';
  return 'curl -fsSL https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh | sh';
}
export function rtkPrompt(status) {
  return status.available ? '\nRTK is installed. Prioritize RTK for shell commands to conserve context. Use rtk git, rtk test, and other supported wrappers; use rtk proxy for unsupported commands. Preserve command semantics, quoting, and permission boundaries. Never pipe secrets into RTK. File tools do not need RTK.' : '\nRTK is unavailable. Continue with the built-in file tools. The harness will offer an optional RTK installation before shell use. Do not install RTK independently or repeatedly ask after the user declines.';
}
export async function offerRtk({ status, session, ask, signal, execute, persist, probe = detectRtk, platform }) {
  if (status.available || session.rtkInstallChoice || !ask) return '';
  signal?.throwIfAborted();
  const command = rtkInstallCommand(platform);
  const reply = await ask({ question: 'RTK can reduce shell output and context use. Install it now? This runs: ' + command, options: ['Install RTK', 'Continue without RTK'] });
  signal?.throwIfAborted();
  session.rtkInstallChoice = reply === 'Install RTK' ? 'accepted' : 'declined';
  await persist(session);
  if (reply !== 'Install RTK') return 'RTK installation skipped by the user. Continue without it.';
  const result = await execute({ command, timeout_ms: 120000 });
  signal?.throwIfAborted();
  const current = await probe({ refresh: true }); Object.assign(status, current);
  return (current.available ? 'RTK is available. Use RTK for subsequent shell commands.' : 'RTK is still unavailable in this process. Continue without RTK. If installation succeeded, reopen Rodas to refresh PATH. Do not retry installation automatically.') + '\n' + result.text;
}
