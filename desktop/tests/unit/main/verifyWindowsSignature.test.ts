// @vitest-environment node
import type * as ChildProcess from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
    stdout: '{}',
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
  ALLOWED_WINDOWS_PUBLISHERS,
  ALLOWED_WINDOWS_ROOT_SPKI_SHA256,
} from '../../../src/shared/allowedWindowsPublishers';
import {
  CONCORD_UPDATE_PATH_ENV,
  EXTRACT_CHAIN_SCRIPT,
  extractWindowsSignatureInspection,
  verifyWindowsSignatureInspection,
  type CertInfo,
  type WindowsSignatureInspection,
} from '../../../src/main/verifyWindowsSignature';

interface GeneratedChain {
  certs: CertInfo[];
  rootSpkiSha256: string;
}

function buildTestChain(
  dir: string,
  prefix: string,
  opts: {
    leafDn?: string;
    issuerCn?: string;
    leafEku?: string;
  } = {}
): GeneratedChain {
  const leafDn =
    opts.leafDn ?? '/C=US/ST=Virginia/L=Richmond/O=Concord Voice LLC/CN=Concord Voice LLC';
  const issuerCn = opts.issuerCn ?? 'Microsoft ID Verified CS AOC CA 04';
  const leafEku = opts.leafEku ?? 'codeSigning';

  const rootKey = path.join(dir, `${prefix}-root.key`);
  const rootPem = path.join(dir, `${prefix}-root.pem`);
  const rootDer = path.join(dir, `${prefix}-root.der`);
  const rootCfg = path.join(dir, `${prefix}-root.cnf`);
  fs.writeFileSync(
    rootCfg,
    '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=v3\n[dn]\nCN=Test Identity Root CA 2020\n[v3]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n'
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      rootKey,
      '-out',
      rootPem,
      '-days',
      '7',
      '-config',
      rootCfg,
    ],
    { stdio: 'pipe' }
  );
  execFileSync('openssl', ['x509', '-in', rootPem, '-outform', 'DER', '-out', rootDer], {
    stdio: 'pipe',
  });

  const pcaKey = path.join(dir, `${prefix}-pca.key`);
  const pcaCsr = path.join(dir, `${prefix}-pca.csr`);
  const pcaPem = path.join(dir, `${prefix}-pca.pem`);
  const pcaDer = path.join(dir, `${prefix}-pca.der`);
  const caExt = path.join(dir, `${prefix}-ca.ext`);
  fs.writeFileSync(
    caExt,
    'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n'
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      pcaKey,
      '-out',
      pcaCsr,
      '-subj',
      '/CN=Microsoft ID Verified Code Signing PCA 2021',
    ],
    { stdio: 'pipe' }
  );
  execFileSync(
    'openssl',
    [
      'x509',
      '-req',
      '-in',
      pcaCsr,
      '-CA',
      rootPem,
      '-CAkey',
      rootKey,
      '-CAcreateserial',
      '-out',
      pcaPem,
      '-days',
      '7',
      '-extfile',
      caExt,
    ],
    { stdio: 'pipe' }
  );
  execFileSync('openssl', ['x509', '-in', pcaPem, '-outform', 'DER', '-out', pcaDer], {
    stdio: 'pipe',
  });

  const issKey = path.join(dir, `${prefix}-iss.key`);
  const issCsr = path.join(dir, `${prefix}-iss.csr`);
  const issPem = path.join(dir, `${prefix}-iss.pem`);
  const issDer = path.join(dir, `${prefix}-iss.der`);
  execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      issKey,
      '-out',
      issCsr,
      '-subj',
      `/CN=${issuerCn}`,
    ],
    { stdio: 'pipe' }
  );
  execFileSync(
    'openssl',
    [
      'x509',
      '-req',
      '-in',
      issCsr,
      '-CA',
      pcaPem,
      '-CAkey',
      pcaKey,
      '-CAcreateserial',
      '-out',
      issPem,
      '-days',
      '7',
      '-extfile',
      caExt,
    ],
    { stdio: 'pipe' }
  );
  execFileSync('openssl', ['x509', '-in', issPem, '-outform', 'DER', '-out', issDer], {
    stdio: 'pipe',
  });

  const leafKey = path.join(dir, `${prefix}-leaf.key`);
  const leafCsr = path.join(dir, `${prefix}-leaf.csr`);
  const leafPem = path.join(dir, `${prefix}-leaf.pem`);
  const leafDer = path.join(dir, `${prefix}-leaf.der`);
  const leafExt = path.join(dir, `${prefix}-leaf.ext`);
  fs.writeFileSync(
    leafExt,
    `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=${leafEku}\n`
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      leafKey,
      '-out',
      leafCsr,
      '-subj',
      leafDn,
    ],
    { stdio: 'pipe' }
  );
  execFileSync(
    'openssl',
    [
      'x509',
      '-req',
      '-in',
      leafCsr,
      '-CA',
      issPem,
      '-CAkey',
      issKey,
      '-CAcreateserial',
      '-out',
      leafPem,
      '-days',
      '7',
      '-extfile',
      leafExt,
    ],
    { stdio: 'pipe' }
  );
  execFileSync('openssl', ['x509', '-in', leafPem, '-outform', 'DER', '-out', leafDer], {
    stdio: 'pipe',
  });

  const rootDerBuf = fs.readFileSync(rootDer);
  const rootCert = new X509Certificate(rootDerBuf);
  const rootSpkiSha256 = createHash('sha256')
    .update(rootCert.publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');

  return {
    rootSpkiSha256,
    certs: [
      {
        subjectCN: 'Concord Voice LLC',
        issuerCN: issuerCn,
        rawDerBase64: fs.readFileSync(leafDer).toString('base64'),
      },
      {
        subjectCN: issuerCn,
        issuerCN: 'Microsoft ID Verified Code Signing PCA 2021',
        rawDerBase64: fs.readFileSync(issDer).toString('base64'),
      },
      {
        subjectCN: 'Microsoft ID Verified Code Signing PCA 2021',
        issuerCN: 'Test Identity Root CA 2020',
        rawDerBase64: fs.readFileSync(pcaDer).toString('base64'),
      },
      {
        subjectCN: 'Test Identity Root CA 2020',
        issuerCN: 'Test Identity Root CA 2020',
        rawDerBase64: rootDerBuf.toString('base64'),
      },
    ],
  };
}

let certDir: string;
let validChain: GeneratedChain;
let rogueChain: GeneratedChain;
let wrongOrgChain: GeneratedChain;
let wrongEkuChain: GeneratedChain;

beforeAll(() => {
  certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'concord-win-x509-'));
  validChain = buildTestChain(certDir, 'valid');
  rogueChain = buildTestChain(certDir, 'rogue', { issuerCn: 'Microsoft ID Verified CS Fake CA' });
  wrongOrgChain = buildTestChain(certDir, 'wrong-org', {
    leafDn: '/C=US/ST=Virginia/L=Richmond/O=Other LLC/CN=Concord Voice LLC',
  });
  wrongEkuChain = buildTestChain(certDir, 'wrong-eku', { leafEku: 'clientAuth' });
});

afterAll(() => {
  fs.rmSync(certDir, { recursive: true, force: true });
});

function makeInspection(
  chain: CertInfo[],
  overrides: Partial<WindowsSignatureInspection> = {}
): WindowsSignatureInspection {
  return {
    chainBuildOk: true,
    hasTimestamp: true,
    chain,
    versionInfo: { productVersion: '0.6.2', fileVersion: '0.6.2.0' },
    ...overrides,
  };
}

describe('verifyWindowsSignatureInspection', () => {
  it('pins the production Microsoft Identity Verification Root CA 2020 SPKI SHA-256', () => {
    expect(ALLOWED_WINDOWS_ROOT_SPKI_SHA256).toEqual([
      'dedb13bcde2375995a1c37bd68a7c4a82af5cbb9c4df821b62d5733009028f07',
    ]);
  });

  it('accepts a valid 4-cert chain with pinned root SPKI, full DN, Code Signing EKU, timestamp, and matching version', () => {
    expect(
      verifyWindowsSignatureInspection(makeInspection(validChain.certs), {
        allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
        allowedRootSpkiSha256: [validChain.rootSpkiSha256],
        expectedVersion: '0.6.2',
      })
    ).toBeNull();
  });

  it('rejects a rogue CA chain even with matching leaf CN and intermediate CN prefix', () => {
    expect(
      verifyWindowsSignatureInspection(makeInspection(rogueChain.certs), {
        allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
        allowedRootSpkiSha256: [validChain.rootSpkiSha256],
        expectedVersion: '0.6.2',
      })
    ).toMatch(/root certificate SPKI is not pinned/);
  });

  it('rejects a valid-root chain whose leaf Subject DN attributes do not match policy', () => {
    expect(
      verifyWindowsSignatureInspection(makeInspection(wrongOrgChain.certs), {
        allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
        allowedRootSpkiSha256: [wrongOrgChain.rootSpkiSha256],
        expectedVersion: '0.6.2',
      })
    ).toMatch(/subject attribute mismatch: O/);
  });

  it('rejects a leaf certificate missing the Code Signing EKU', () => {
    expect(
      verifyWindowsSignatureInspection(makeInspection(wrongEkuChain.certs), {
        allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
        allowedRootSpkiSha256: [wrongEkuChain.rootSpkiSha256],
        expectedVersion: '0.6.2',
      })
    ).toMatch(/Code Signing EKU/);
  });

  it('rejects a broken parent-child signature link in the chain', () => {
    const spliced = [
      validChain.certs[0],
      rogueChain.certs[1],
      rogueChain.certs[2],
      rogueChain.certs[3],
    ];
    expect(
      verifyWindowsSignatureInspection(makeInspection(spliced), {
        allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
        allowedRootSpkiSha256: [rogueChain.rootSpkiSha256],
        expectedVersion: '0.6.2',
      })
    ).toMatch(/signature mismatch/);
  });

  it('rejects chainBuildOk=false and missing RFC 3161 timestamp', () => {
    expect(
      verifyWindowsSignatureInspection(makeInspection(validChain.certs, { chainBuildOk: false }), {
        allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
        allowedRootSpkiSha256: [validChain.rootSpkiSha256],
      })
    ).toMatch(/chain validation failed/);

    expect(
      verifyWindowsSignatureInspection(makeInspection(validChain.certs, { hasTimestamp: false }), {
        allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
        allowedRootSpkiSha256: [validChain.rootSpkiSha256],
      })
    ).toMatch(/timestamp/);
  });

  it('rejects an empty or leaf-only chain', () => {
    expect(
      verifyWindowsSignatureInspection(makeInspection([]), {
        allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
        allowedRootSpkiSha256: [validChain.rootSpkiSha256],
      })
    ).toMatch(/empty/);

    expect(
      verifyWindowsSignatureInspection(makeInspection([validChain.certs[0]]), {
        allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
        allowedRootSpkiSha256: [validChain.rootSpkiSha256],
      })
    ).toMatch(/chain too short/);
  });

  it('rejects a validly signed older installer whose PE version does not match expectedVersion', () => {
    expect(
      verifyWindowsSignatureInspection(
        makeInspection(validChain.certs, {
          versionInfo: { productVersion: '0.6.1', fileVersion: '0.6.1.0' },
        }),
        {
          allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
          allowedRootSpkiSha256: [validChain.rootSpkiSha256],
          expectedVersion: '0.6.2',
        }
      )
    ).toMatch(/ProductVersion mismatch/);

    expect(
      verifyWindowsSignatureInspection(
        makeInspection(validChain.certs, {
          versionInfo: { productVersion: '0.6.2', fileVersion: '0.6.1.0' },
        }),
        {
          allowedPublishers: ALLOWED_WINDOWS_PUBLISHERS,
          allowedRootSpkiSha256: [validChain.rootSpkiSha256],
          expectedVersion: '0.6.2',
        }
      )
    ).toMatch(/FileVersion mismatch/);
  });
});

describe('extractWindowsSignatureInspection', () => {
  let originalPlatform: PropertyDescriptor | undefined;

  beforeEach(() => {
    spawnState.calls = [];
    spawnState.behavior = {
      kind: 'exit',
      code: 0,
      stdout: JSON.stringify(makeInspection(validChain.certs)),
    };
    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  });

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
  });

  it('returns null without spawning on non-win32 platforms', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    await expect(
      extractWindowsSignatureInspection('/tmp/ConcordVoice-1.0.0-windows-x64-Setup.exe')
    ).resolves.toBeNull();
    expect(spawnState.calls).toHaveLength(0);
  });

  it('uses a constant PowerShell argv and passes the path exclusively via env.CONCORD_UPDATE_PATH', async () => {
    const benignPath = 'C:\\Users\\Alice\\AppData\\Local\\ConcordVoice\\pending\\update.exe';
    const metacharDirPath =
      "C:\\Users\\O\u2018\u2019\u201A\u201BConnor';$(calc)`x`[1]\\pending\\ConcordVoice-1.0.0-windows-x64-Setup.exe";

    const firstRes = await extractWindowsSignatureInspection(benignPath);
    const secondRes = await extractWindowsSignatureInspection(metacharDirPath);

    expect(firstRes?.chain).toHaveLength(4);
    expect(secondRes?.chain).toHaveLength(4);
    expect(spawnState.calls).toHaveLength(2);
    const expectedArgs = ['-NoProfile', '-NonInteractive', '-Command', EXTRACT_CHAIN_SCRIPT];
    expect(spawnState.calls[0].args).toEqual(expectedArgs);
    expect(spawnState.calls[1].args).toEqual(expectedArgs);
    expect(EXTRACT_CHAIN_SCRIPT).toContain('-LiteralPath $env:CONCORD_UPDATE_PATH');
    expect(spawnState.calls[0].opts.env?.[CONCORD_UPDATE_PATH_ENV]).toBe(benignPath);
    expect(spawnState.calls[1].opts.env?.[CONCORD_UPDATE_PATH_ENV]).toBe(metacharDirPath);
  });

  it.each([
    ['empty path', ''],
    ['NUL byte', 'C:\\pending\\update.exe\0evil'],
    ['carriage return', 'C:\\pending\\update\r.exe'],
    ['line feed', 'C:\\pending\\update\n.exe'],
    ['curly quote filename', 'C:\\pending\\Concord\u2019$(calc)\u2019.exe'],
    ['ASCII single quote filename', "C:\\pending\\Concord'Setup.exe"],
    ['double-dot filename', 'C:\\pending\\Concord..Setup.exe'],
    ['non-exe filename', 'C:\\pending\\ConcordVoice.msi'],
  ])('rejects %s before spawning PowerShell', async (_label, filePath) => {
    await expect(extractWindowsSignatureInspection(filePath)).rejects.toThrow(/invalid/i);
    expect(spawnState.calls).toHaveLength(0);
  });

  it('rejects on spawn error, non-zero exit, empty output, null JSON, and invalid JSON', async () => {
    const file = 'C:\\pending\\ConcordVoice-1.0.0-windows-x64-Setup.exe';

    spawnState.behavior = { kind: 'error', message: 'ENOENT' };
    await expect(extractWindowsSignatureInspection(file)).rejects.toThrow(
      /spawn powershell failed/
    );

    spawnState.behavior = { kind: 'exit', code: 1, stderr: 'bad signature' };
    await expect(extractWindowsSignatureInspection(file)).rejects.toThrow(/exit 1/);

    spawnState.behavior = { kind: 'exit', code: 0, stdout: '   ' };
    await expect(extractWindowsSignatureInspection(file)).rejects.toThrow(
      /empty PowerShell output/
    );

    spawnState.behavior = { kind: 'exit', code: 0, stdout: 'null' };
    await expect(extractWindowsSignatureInspection(file)).rejects.toThrow(/null inspection/);

    spawnState.behavior = { kind: 'exit', code: 0, stdout: '{not json' };
    await expect(extractWindowsSignatureInspection(file)).rejects.toThrow(/invalid JSON/);

    spawnState.behavior = {
      kind: 'exit',
      code: 0,
      stdout: JSON.stringify({
        chainBuildOk: true,
        versionInfo: { productVersion: '0.6.2', fileVersion: '0.6.2' },
      }),
    };
    await expect(extractWindowsSignatureInspection(file)).rejects.toThrow(/chain status flags/);

    spawnState.behavior = {
      kind: 'exit',
      code: 0,
      stdout: JSON.stringify({ chainBuildOk: true, hasTimestamp: true, chain: [] }),
    };
    await expect(extractWindowsSignatureInspection(file)).rejects.toThrow(/versionInfo/);

    spawnState.behavior = {
      kind: 'exit',
      code: 0,
      stdout: JSON.stringify({
        chainBuildOk: true,
        hasTimestamp: true,
        chain: [{ bad: true }],
        versionInfo: { productVersion: '0.6.2', fileVersion: '0.6.2' },
      }),
    };
    await expect(extractWindowsSignatureInspection(file)).rejects.toThrow(/malformed certificate/);
  });

  it('sets IgnoreNotTimeValid in EXTRACT_CHAIN_SCRIPT for timestamped short-lived leaves and normalizes single-object chain', async () => {
    expect(EXTRACT_CHAIN_SCRIPT).toContain('IgnoreNotTimeValid');
    const file = 'C:\\pending\\ConcordVoice-1.0.0-windows-x64-Setup.exe';
    spawnState.behavior = {
      kind: 'exit',
      code: 0,
      stdout: JSON.stringify({
        chainBuildOk: true,
        hasTimestamp: true,
        chain: validChain.certs[0],
        versionInfo: { productVersion: '0.6.2', fileVersion: '0.6.2' },
      }),
    };
    const parsed = await extractWindowsSignatureInspection(file);
    expect(parsed?.chain).toEqual([validChain.certs[0]]);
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

        await expect(extractWindowsSignatureInspection(installerPath)).rejects.toThrow();
        expect(fs.existsSync(marker)).toBe(false);
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
    30_000
  );
});
