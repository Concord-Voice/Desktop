// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { webBuildInfo } from './web-build-info';

// A Git hook exports GIT_DIR, which would point the commands below at the developer's repository.
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];

// Real repositories. The developer's own Git config is ignored, so commit signing cannot interfere.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

let tmp: string;
let repo: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', env }).trim();
}
function commit(message: string): void {
  git('commit', '-q', '--allow-empty', '-m', message);
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'web-build-info-'));
  repo = path.join(tmp, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env });
  writeFileSync(path.join(repo, 'package.json'), '{"version":"0.6.0"}');
  git('add', 'package.json');
  commit('first');
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('webBuildInfo', () => {
  it('counts commits on the main line, not those inside a merged branch', () => {
    commit('second');
    git('checkout', '-q', '-b', 'side');
    commit('side 1');
    commit('side 2');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'side');

    expect(git('rev-list', '--count', 'HEAD')).toBe('5');
    expect(webBuildInfo(repo)).toEqual({ version: '0.6.3', commit: git('rev-parse', 'HEAD') });
  });

  it('marks a build with an untracked file, even when Git is set to hide those', () => {
    git('config', 'status.showUntrackedFiles', 'no');
    writeFileSync(path.join(repo, 'stray.png'), '');
    expect(webBuildInfo(repo).commit).toBe(`${git('rev-parse', 'HEAD')}-dirty`);
  });

  // public/ ships as it is, and an ignored src/x.js would replace src/x.ts in the bundle.
  it.each(['public', 'src', 'web'])('marks a build with an ignored file in %s/', (folder) => {
    writeFileSync(path.join(repo, '.git/info/exclude'), 'stray.js\n');
    writeFileSync(path.join(repo, 'stray.js'), '');
    expect(webBuildInfo(repo).commit).toBe(git('rev-parse', 'HEAD'));
    mkdirSync(path.join(repo, folder));
    writeFileSync(path.join(repo, folder, 'stray.js'), '');
    expect(webBuildInfo(repo).commit).toBe(`${git('rev-parse', 'HEAD')}-dirty`);
  });

  it('marks a build from a changed tracked file', () => {
    writeFileSync(path.join(repo, 'package.json'), '{"version":"0.7.0"}');
    expect(webBuildInfo(repo)).toEqual({
      version: '0.7.1',
      commit: `${git('rev-parse', 'HEAD')}-dirty`,
    });
  });

  it('refuses a shallow clone instead of counting short', () => {
    commit('second');
    const shallow = path.join(tmp, 'shallow');
    git('clone', '-q', '--depth', '1', `file://${repo}`, shallow);
    expect(() => webBuildInfo(shallow)).toThrow(/full Git history/);
  });

  it('fails outside a Git repository', () => {
    writeFileSync(path.join(tmp, 'package.json'), '{"version":"0.6.0"}');
    expect(() => webBuildInfo(tmp)).toThrow(/not a git repository/);
  });
});
