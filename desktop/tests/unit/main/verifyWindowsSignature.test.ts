// @vitest-environment node
import type * as ChildProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PWSH_PATH = '/opt/homebrew/bin/pwsh';
const HAS_PWSH = fs.existsSync(PWSH_PATH);

type MockSpawnBehavior =
  | { kind: 'exit'; code: number; stdout?: string; stderr?: string }
  | { kind: 'error'; message: string }
  | { kind: 'pwsh'; cwd: string };

const spawnState = vi.hoisted(() => ({
  calls: [] as Array<{
    cmd: string;
    args: string[];
    opts: { env?: NodeJS.ProcessEnv; timeout?: number };
  }>,
  behavior: {
    kind: 'exit',
    code: 0,
    stdout: '[]',
    stderr: '',
  } as MockSpawnBehavior,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>();
  return {
    ...actual,
    spawn: (
      cmd: string,
      args: string[],
      opts: { env?: NodeJS.ProcessEnv; timeout?: number } = {}
    ) => {
      spawnState.calls.push({ cmd, args, opts });
      if (spawnState.behavior.kind === 'pwsh') {
        return actual.spawn(PWSH_PATH, args, { ...opts, cwd: spawnState.behavior.cwd });
      }
      const proc = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
      };
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      const behavior = spawnState.behavior;
      queueMicrotask(() => {
        if (behavior.kind === 'error') {
          proc.emit('error', new Error(behavior.message));
          return;
        }
        if (behavior.stdout) proc.stdout.emit('data', Buffer.from(behavior.stdout, 'utf-8'));
        if (behavior.stderr) proc.stderr.emit('data', Buffer.from(behavior.stderr, 'utf-8'));
        proc.emit('close', behavior.code);
      });
      return proc;
    },
  };
});

import {
  CONCORD_UPDATE_PATH_ENV,
  EXTRACT_CHAIN_SCRIPT,
  extractChain,
  verifyChain,
  type CertInfo,
} from '../../../src/main/verifyWindowsSignature';

const ALLOWED = ['Concord Voice LLC'] as const;

const validChain: CertInfo[] = [
  { subjectCN: 'Concord Voice LLC', issuerCN: 'Microsoft ID Verified CS EOC CA 01' },
  {
    subjectCN: 'Microsoft ID Verified CS EOC CA 01',
    issuerCN: 'Microsoft Identity Verification Root CA 2020',
  },
  {
    subjectCN: 'Microsoft Identity Verification Root CA 2020',
    issuerCN: 'Microsoft Identity Verification Root CA 2020',
  },
];

describe('verifyChain', () => {
  it('accepts a valid chain with pinned intermediate', () => {
    expect(verifyChain(validChain, ALLOWED)).toBeNull();
  });

  it('rejects an empty chain', () => {
    expect(verifyChain([], ALLOWED)).toMatch(/empty/);
  });

  it('rejects a leaf whose CN is not in the allow-list', () => {
    const bad = [{ ...validChain[0], subjectCN: 'Evil Co' }, ...validChain.slice(1)];
    expect(verifyChain(bad, ALLOWED)).toMatch(/unauthorized publisher/);
  });

  it('rejects a chain whose leaf is not issued by the pinned intermediate', () => {
    const bad = [
      { subjectCN: 'Concord Voice LLC', issuerCN: 'Some Other CA' },
      { subjectCN: 'Some Other CA', issuerCN: 'Some Other Root' },
      { subjectCN: 'Some Other Root', issuerCN: 'Some Other Root' },
    ];
    expect(verifyChain(bad, ALLOWED)).toMatch(/not issued by pinned/);
  });

  it('rejects a single-element (leaf-only) chain even if the CN claim starts with the pinned prefix', () => {
    const bad = [{ subjectCN: 'Concord Voice LLC', issuerCN: 'Microsoft ID Verified CS Fake' }];
    expect(verifyChain(bad, ALLOWED)).toMatch(/chain too short/);
  });

  it('accepts a leaf issued by any CS-pattern intermediate, not just EOC CA 01', () => {
    const chain = [
      { subjectCN: 'Concord Voice LLC', issuerCN: 'Microsoft ID Verified CS AOC CA 02' },
      {
        subjectCN: 'Microsoft ID Verified CS AOC CA 02',
        issuerCN: 'Microsoft Identity Verification Root CA 2020',
      },
      validChain[2],
    ];
    expect(verifyChain(chain, ALLOWED)).toBeNull();
  });
});

describe('extractChain', () => {
  let originalPlatform: PropertyDescriptor | undefined;

  beforeEach(() => {
    spawnState.calls = [];
    spawnState.behavior = {
      kind: 'exit',
      code: 0,
      stdout: JSON.stringify(validChain),
    };
    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  });

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
  });

  it('returns an empty array without spawning on non-win32 platforms', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    await expect(extractChain('/tmp/ConcordVoice-1.0.0-windows-x64-Setup.exe')).resolves.toEqual(
      []
    );
    expect(spawnState.calls).toHaveLength(0);
  });

  it('uses a constant PowerShell argv and passes the path exclusively via env.CONCORD_UPDATE_PATH', async () => {
    const benignPath = 'C:\\Users\\Alice\\AppData\\Local\\ConcordVoice\\pending\\update.exe';
    const metacharDirPath =
      "C:\\Users\\O\u2018\u2019\u201A\u201BConnor';$(calc)`x`[1]\\pending\\ConcordVoice-1.0.0-windows-x64-Setup.exe";

    await expect(extractChain(benignPath)).resolves.toEqual(validChain);
    await expect(extractChain(metacharDirPath)).resolves.toEqual(validChain);

    expect(spawnState.calls).toHaveLength(2);
    const [first, second] = spawnState.calls;
    const expectedArgs = ['-NoProfile', '-NonInteractive', '-Command', EXTRACT_CHAIN_SCRIPT];

    expect(first.args).toEqual(expectedArgs);
    expect(second.args).toEqual(expectedArgs);
    expect(first.args.join('\0')).toBe(second.args.join('\0'));
    expect(EXTRACT_CHAIN_SCRIPT).toContain('-LiteralPath $env:CONCORD_UPDATE_PATH');
    expect(first.args.join(' ')).not.toContain(benignPath);
    expect(second.args.join(' ')).not.toContain(metacharDirPath);
    expect(first.opts.env?.[CONCORD_UPDATE_PATH_ENV]).toBe(benignPath);
    expect(second.opts.env?.[CONCORD_UPDATE_PATH_ENV]).toBe(metacharDirPath);
    expect(first.opts.timeout).toBe(30_000);
  });

  it.each([
    ['empty path', ''],
    ['NUL byte', 'C:\\pending\\update.exe\0evil'],
    ['carriage return', 'C:\\pending\\update\r.exe'],
    ['line feed', 'C:\\pending\\update\n.exe'],
    ['U+2018 curly quote filename', 'C:\\pending\\Concord\u2018Setup.exe'],
    ['U+2019 curly quote + subexpression filename', 'C:\\pending\\Concord\u2019$(calc)\u2019.exe'],
    ['U+201A curly quote filename', 'C:\\pending\\Concord\u201ASetup.exe'],
    ['U+201B curly quote filename', 'C:\\pending\\Concord\u201BSetup.exe'],
    ['ASCII single quote filename', "C:\\pending\\Concord'Setup.exe"],
    ['semicolon filename', 'C:\\pending\\Concord;Setup.exe'],
    ['subexpression filename', 'C:\\pending\\$(calc).exe'],
    ['backtick filename', 'C:\\pending\\Concord`nSetup.exe'],
    ['double-dot filename', 'C:\\pending\\Concord..Setup.exe'],
    ['non-exe filename', 'C:\\pending\\ConcordVoice.msi'],
  ])('rejects %s before spawning PowerShell', async (_label, filePath) => {
    await expect(extractChain(filePath)).rejects.toThrow(/invalid/i);
    expect(spawnState.calls).toHaveLength(0);
  });

  it('normalizes a single JSON cert object into an array', async () => {
    spawnState.behavior = {
      kind: 'exit',
      code: 0,
      stdout: JSON.stringify(validChain[0]),
    };
    await expect(
      extractChain('C:\\pending\\ConcordVoice-1.0.0-windows-x64-Setup.exe')
    ).resolves.toEqual([validChain[0]]);
  });

  it('rejects on spawn error, non-zero exit, empty output, null JSON, and invalid JSON', async () => {
    const file = 'C:\\pending\\ConcordVoice-1.0.0-windows-x64-Setup.exe';

    spawnState.behavior = { kind: 'error', message: 'ENOENT' };
    await expect(extractChain(file)).rejects.toThrow(/spawn powershell failed/);

    spawnState.behavior = { kind: 'exit', code: 1, stderr: 'bad signature' };
    await expect(extractChain(file)).rejects.toThrow(/exit 1/);

    spawnState.behavior = { kind: 'exit', code: 0, stdout: '   ' };
    await expect(extractChain(file)).rejects.toThrow(/empty PowerShell output/);

    spawnState.behavior = { kind: 'exit', code: 0, stdout: 'null' };
    await expect(extractChain(file)).rejects.toThrow(/null chain/);

    spawnState.behavior = { kind: 'exit', code: 0, stdout: '{not json' };
    await expect(extractChain(file)).rejects.toThrow(/invalid JSON/);
  });

  it.skipIf(!HAS_PWSH)(
    'does not execute subexpressions when curly quotes reach PowerShell via CONCORD_UPDATE_PATH',
    async () => {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'concord-win-sig-'));
      try {
        const marker = path.join(workDir, 'unexpected-command-marker');
        const hostileDir = path.join(
          workDir,
          `dir\u2019$(New-Item -ItemType File -Name unexpected-command-marker)\u2019`
        );
        const installerPath = path.join(hostileDir, 'ConcordVoice-1.0.0-windows-x64-Setup.exe');

        spawnState.behavior = { kind: 'pwsh', cwd: workDir };

        await expect(extractChain(installerPath)).rejects.toThrow();

        expect(spawnState.calls).toHaveLength(1);
        expect(spawnState.calls[0].args).toEqual([
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          EXTRACT_CHAIN_SCRIPT,
        ]);
        expect(spawnState.calls[0].opts.env?.[CONCORD_UPDATE_PATH_ENV]).toBe(installerPath);
        expect(fs.existsSync(marker)).toBe(false);
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
    30_000
  );
});
