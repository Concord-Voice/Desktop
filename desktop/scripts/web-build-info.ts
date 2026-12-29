import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface WebBuildInfo {
  version: string;
  commit: string;
}

/**
 * The web client's version and commit. Major and minor come from package.json. The third number is
 * how many first-parent commits the built commit has: main's count, if that commit is on main.
 * Nothing here checks that it is. `-dirty` marks a build that holds files the commit does not.
 */
export function webBuildInfo(desktopDir: string): WebBuildInfo {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: desktopDir, encoding: 'utf8' }).trim();

  if (git('rev-parse', '--is-shallow-repository') !== 'false') {
    throw new Error(
      'The web build counts commits, so it needs full Git history: ' +
        'run `git fetch --unshallow`, or set `fetch-depth: 0` in CI.'
    );
  }

  const { version } = JSON.parse(readFileSync(path.join(desktopDir, 'package.json'), 'utf8')) as {
    version: string;
  };
  const [major, minor] = version.split('.');
  const count = git('rev-list', '--first-parent', '--count', 'HEAD');
  // --untracked-files, because a developer's Git config can hide them. ls-files also lists ignored
  // files: public/ ships as it is, and an ignored src/x.js would replace src/x.ts in the bundle.
  const dirty =
    git('status', '--porcelain', '--untracked-files=normal') !== '' ||
    git('ls-files', '--others', '--', 'public', 'src', 'web') !== '';
  return {
    version: `${major}.${minor}.${count}`,
    commit: git('rev-parse', 'HEAD') + (dirty ? '-dirty' : ''),
  };
}
