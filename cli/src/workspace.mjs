import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
export async function workspaceDiff(cwd) {
  const git = args => exec('git', ['--no-pager', '-c', 'color.ui=never', ...args], { cwd, windowsHide: true, timeout: 10000, maxBuffer: 2000000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  try { await git(['rev-parse', '--is-inside-work-tree']); }
  catch (error) { throw new Error(error.code === 'ENOENT' ? 'Git is not installed.' : 'This workspace is not a Git repository.'); }
  const [unstaged, staged, untracked] = await Promise.all([git(['diff', '--no-ext-diff', '--no-textconv']), git(['diff', '--cached', '--no-ext-diff', '--no-textconv']), git(['ls-files', '--others', '--exclude-standard'])]);
  return [staged.stdout && 'Staged changes\n' + staged.stdout, unstaged.stdout && 'Unstaged changes\n' + unstaged.stdout, untracked.stdout && 'Untracked files\n' + untracked.stdout].filter(Boolean).join('\n') || 'No changes in this Git workspace.';
}
