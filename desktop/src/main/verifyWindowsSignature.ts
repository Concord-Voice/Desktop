import { spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import path from 'node:path';
import {
  ALLOWED_WINDOWS_LEAF_SUBJECT_RDNS,
  ALLOWED_WINDOWS_ROOT_SPKI_SHA256,
  CODE_SIGNING_EKU_OID,
} from '../shared/allowedWindowsPublishers';
import { matchesPeFileVersion, matchesPeProductVersion } from '../shared/updateVersion';
import { isAllowedWindowsInstallerFilename } from './updateDownloadGuard';

const ALLOWED_INTERMEDIATE_CN_PREFIX = 'Microsoft ID Verified CS ';
const MAX_POWERSHELL_OUTPUT_BYTES = 262_144;
export const CONCORD_UPDATE_PATH_ENV = 'CONCORD_UPDATE_PATH' as const;

export const EXTRACT_CHAIN_SCRIPT = `
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrEmpty($env:CONCORD_UPDATE_PATH)) { throw 'Missing CONCORD_UPDATE_PATH' }
$sig = Get-AuthenticodeSignature -LiteralPath $env:CONCORD_UPDATE_PATH
if ($sig.Status -ne 'Valid') { throw "Authenticode status: $($sig.Status)" }
$chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
# Trusted Signing leaves are 72-hour short-lived; Get-AuthenticodeSignature
# already validated the signature lifetime at the RFC 3161 timestamp time.
$chain.ChainPolicy.VerificationFlags = [System.Security.Cryptography.X509Certificates.X509VerificationFlags]::IgnoreNotTimeValid
$chainBuildOk = $chain.Build($sig.SignerCertificate)
$hasTimestamp = ($null -ne $sig.TimeStamperCertificate)
$nameType = [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName
$elements = @($chain.ChainElements | ForEach-Object {
  $cert = $_.Certificate
  [PSCustomObject]@{
    subjectCN    = $cert.GetNameInfo($nameType, $false)
    issuerCN     = $cert.GetNameInfo($nameType, $true)
    rawDerBase64 = [Convert]::ToBase64String($cert.RawData)
  }
})
$ver = (Get-Item -LiteralPath $env:CONCORD_UPDATE_PATH).VersionInfo
[PSCustomObject]@{
  chainBuildOk = [bool]$chainBuildOk
  hasTimestamp = [bool]$hasTimestamp
  chain        = $elements
  versionInfo  = [PSCustomObject]@{
    productVersion = if ($null -ne $ver.ProductVersion) { [string]$ver.ProductVersion } else { '' }
    fileVersion    = if ($null -ne $ver.FileVersion) { [string]$ver.FileVersion } else { '' }
  }
} | ConvertTo-Json -Depth 4
`;

export interface CertInfo {
  subjectCN: string;
  issuerCN: string;
  rawDerBase64: string;
}

export interface WindowsVersionInfo {
  productVersion: string;
  fileVersion: string;
}

export interface WindowsSignatureInspection {
  chainBuildOk: boolean;
  hasTimestamp: boolean;
  chain: CertInfo[];
  versionInfo: WindowsVersionInfo;
}

export interface WindowsVerifyOptions {
  allowedPublishers: readonly string[];
  expectedVersion?: string;
  allowedRootSpkiSha256?: readonly string[];
  leafSubjectRdns?: Readonly<Record<string, string>>;
}

// Resolve via %SystemRoot% (with C:\Windows fallback) instead of hardcoding
// the drive — ARM64 Windows and enterprise imaging can relocate the system
// root. Absolute-path resolution still satisfies SonarQube S4036.
const SYSTEM_ROOT = process.env.SystemRoot ?? String.raw`C:\Windows`;
const WINDOWS_POWERSHELL_PATH = path.join(
  SYSTEM_ROOT,
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
);

function normalizeCertInfo(raw: unknown): CertInfo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.subjectCN !== 'string' ||
    typeof record.issuerCN !== 'string' ||
    typeof record.rawDerBase64 !== 'string'
  ) {
    return null;
  }
  return {
    subjectCN: record.subjectCN,
    issuerCN: record.issuerCN,
    rawDerBase64: record.rawDerBase64,
  };
}

function parseInspectionPayload(stdout: string): WindowsSignatureInspection {
  const parsed = JSON.parse(stdout) as Record<string, unknown> | null;
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('extractWindowsSignatureInspection: null inspection from PowerShell');
  }
  if (typeof parsed.chainBuildOk !== 'boolean' || typeof parsed.hasTimestamp !== 'boolean') {
    throw new Error('extractWindowsSignatureInspection: missing chain status flags');
  }
  let rawChain: unknown[];
  if (Array.isArray(parsed.chain)) {
    rawChain = parsed.chain;
  } else if (parsed.chain != null) {
    rawChain = [parsed.chain];
  } else {
    rawChain = [];
  }
  const chain: CertInfo[] = [];
  for (const item of rawChain) {
    const normalized = normalizeCertInfo(item);
    if (!normalized) {
      throw new Error('extractWindowsSignatureInspection: malformed certificate entry');
    }
    chain.push(normalized);
  }
  const rawVer = parsed.versionInfo;
  if (typeof rawVer !== 'object' || rawVer === null) {
    throw new Error('extractWindowsSignatureInspection: missing PE versionInfo');
  }
  const ver = rawVer as Record<string, unknown>;
  if (typeof ver.productVersion !== 'string' || typeof ver.fileVersion !== 'string') {
    throw new Error('extractWindowsSignatureInspection: malformed PE versionInfo');
  }
  return {
    chainBuildOk: parsed.chainBuildOk,
    hasTimestamp: parsed.hasTimestamp,
    chain,
    versionInfo: {
      productVersion: ver.productVersion,
      fileVersion: ver.fileVersion,
    },
  };
}

function handlePowerShellClose(
  code: number | null,
  overflowed: boolean,
  stdout: string,
  stderr: string,
  resolve: (out: string) => void,
  reject: (err: Error) => void
): void {
  if (overflowed) {
    reject(new Error('extractWindowsSignatureInspection: PowerShell output exceeded limit'));
    return;
  }
  if (code !== 0) {
    reject(
      new Error(`extractWindowsSignatureInspection failed (exit ${code}): ${stderr || stdout}`)
    );
    return;
  }
  if (!stdout.trim()) {
    reject(new Error('extractWindowsSignatureInspection: empty PowerShell output'));
    return;
  }
  resolve(stdout);
}

function runPowerShellInspection(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      WINDOWS_POWERSHELL_PATH,
      ['-NoProfile', '-NonInteractive', '-Command', EXTRACT_CHAIN_SCRIPT],
      {
        timeout: 30_000,
        env: { ...process.env, [CONCORD_UPDATE_PATH_ENV]: filePath },
      }
    );
    let stdout = '';
    let stderr = '';
    let totalBytes = 0;
    let overflowed = false;
    const appendBounded = (target: 'stdout' | 'stderr', chunk: Buffer): void => {
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_POWERSHELL_OUTPUT_BYTES) {
        overflowed = true;
        proc.kill?.();
        return;
      }
      if (target === 'stdout') stdout += chunk.toString('utf-8');
      else stderr += chunk.toString('utf-8');
    };
    proc.stdout.on('data', (d: Buffer) => appendBounded('stdout', d));
    proc.stderr.on('data', (d: Buffer) => appendBounded('stderr', d));
    proc.on('error', (err) => {
      reject(new Error(`spawn powershell failed: ${err.message}`));
    });
    proc.on('close', (code) =>
      handlePowerShellClose(code, overflowed, stdout, stderr, resolve, reject)
    );
  });
}

/**
 * Extract the full Authenticode certificate chain (DER-encoded), chain build
 * status, timestamp presence, and PE version resources from a signed installer
 * using a constant PowerShell script and env.CONCORD_UPDATE_PATH.
 * Returns null on non-Windows platforms.
 */
export async function extractWindowsSignatureInspection(
  filePath: string
): Promise<WindowsSignatureInspection | null> {
  if (process.platform !== 'win32') return null;
  if (typeof filePath !== 'string' || filePath.length === 0 || /[\0\r\n]/.test(filePath)) {
    throw new Error('extractWindowsSignatureInspection: invalid update file path');
  }
  const baseName = path.win32.basename(filePath);
  if (!isAllowedWindowsInstallerFilename(baseName)) {
    throw new Error('extractWindowsSignatureInspection: invalid Windows installer filename');
  }
  const stdout = await runPowerShellInspection(filePath);
  try {
    return parseInspectionPayload(stdout);
  } catch (e) {
    throw new Error(`extractWindowsSignatureInspection: invalid JSON — ${(e as Error).message}`);
  }
}

function decodeCanonicalDerBase64(value: string): Buffer | null {
  if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  if (buf.length === 0 || buf.toString('base64') !== value) return null;
  return buf;
}

function parseSingleValueRdns(subject: string): Map<string, string> | null {
  const map = new Map<string, string>();
  const lines = subject.split('\n');
  for (const line of lines) {
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) return null;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (!key || !val || map.has(key)) return null;
    map.set(key, val);
  }
  return map;
}

function computeSpkiSha256Hex(cert: X509Certificate): string {
  const spki = cert.publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(spki).digest('hex');
}

function parseDerChain(chain: readonly CertInfo[]): X509Certificate[] | string {
  if (chain.length === 0) return 'empty cert chain';
  if (chain.length < 2) {
    return 'chain too short: leaf-only chain cannot be validated against pinned root';
  }
  const certs: X509Certificate[] = [];
  for (let i = 0; i < chain.length; i += 1) {
    const der = decodeCanonicalDerBase64(chain[i].rawDerBase64);
    if (!der) {
      return `invalid DER certificate encoding at index ${i}`;
    }
    try {
      certs.push(new X509Certificate(der));
    } catch {
      return `unparseable X.509 certificate at index ${i}`;
    }
  }
  return certs;
}

function verifyCertificateChainLinks(
  certs: readonly X509Certificate[],
  allowedRootSpkiSha256: readonly string[]
): string | null {
  if (certs[0].ca) {
    return 'leaf certificate must not be a CA';
  }
  for (let i = 0; i < certs.length - 1; i += 1) {
    const child = certs[i];
    const parent = certs[i + 1];
    if (!parent.ca) {
      return `issuer certificate at index ${i + 1} is not a CA`;
    }
    if (!child.checkIssued(parent) || !child.verify(parent.publicKey)) {
      return `certificate chain signature mismatch between index ${i} and ${i + 1}`;
    }
  }
  const root = certs[certs.length - 1];
  if (!root.ca || !root.checkIssued(root) || !root.verify(root.publicKey)) {
    return 'root certificate is not a valid self-signed CA';
  }
  const rootSpki = computeSpkiSha256Hex(root);
  if (!allowedRootSpkiSha256.includes(rootSpki)) {
    return 'root certificate SPKI is not pinned';
  }
  return null;
}

function verifyLeafAndIntermediateIdentity(
  leafCert: X509Certificate,
  issuerCert: X509Certificate,
  allowedPublishers: readonly string[],
  leafSubjectRdns: Readonly<Record<string, string>>
): string | null {
  const leafRdns = parseSingleValueRdns(leafCert.subject);
  if (!leafRdns) return 'leaf certificate subject DN is malformed or has duplicate attributes';
  const issuerRdns = parseSingleValueRdns(issuerCert.subject);
  if (!issuerRdns) return 'issuer certificate subject DN is malformed or has duplicate attributes';

  const leafCn = leafRdns.get('CN') ?? '';
  if (!allowedPublishers.includes(leafCn)) {
    return `unauthorized publisher: ${leafCn}`;
  }
  for (const [key, expected] of Object.entries(leafSubjectRdns)) {
    if (leafRdns.get(key) !== expected) {
      return `leaf certificate subject attribute mismatch: ${key}`;
    }
  }
  const issuerCn = issuerRdns.get('CN') ?? '';
  if (!issuerCn.startsWith(ALLOWED_INTERMEDIATE_CN_PREFIX)) {
    return `leaf not issued by pinned Microsoft Trusted Signing intermediate (issuer: ${issuerCn})`;
  }
  if (!leafCert.keyUsage?.includes(CODE_SIGNING_EKU_OID)) {
    return 'leaf certificate is missing Code Signing EKU';
  }
  return null;
}

function verifyPeVersionBinding(
  versionInfo: WindowsVersionInfo,
  expectedVersion: string
): string | null {
  if (!matchesPeProductVersion(versionInfo.productVersion, expectedVersion)) {
    return `installer ProductVersion mismatch (expected ${expectedVersion})`;
  }
  if (!matchesPeFileVersion(versionInfo.fileVersion, expectedVersion)) {
    return `installer FileVersion mismatch (expected ${expectedVersion})`;
  }
  return null;
}

/**
 * Cryptographically verify the extracted Authenticode certificate chain,
 * pinned root SPKI, issuing intermediate prefix, leaf Subject DN, Code Signing
 * EKU, RFC 3161 timestamp presence, and optional PE version binding.
 *
 * Leaf-thumbprint pinning is intentionally NOT used: Microsoft Trusted Signing
 * leaves are 72-hour short-lived and auto-renewed daily.
 */
export function verifyWindowsSignatureInspection(
  inspection: WindowsSignatureInspection,
  options: WindowsVerifyOptions
): string | null {
  if (!inspection.chainBuildOk) {
    return 'Windows certificate chain validation failed';
  }
  if (!inspection.hasTimestamp) {
    return 'installer signature is missing an RFC 3161 timestamp';
  }
  const certs = parseDerChain(inspection.chain);
  if (typeof certs === 'string') return certs;

  const allowedRoots = options.allowedRootSpkiSha256 ?? ALLOWED_WINDOWS_ROOT_SPKI_SHA256;
  const linkError = verifyCertificateChainLinks(certs, allowedRoots);
  if (linkError !== null) return linkError;

  const leafRdns = options.leafSubjectRdns ?? ALLOWED_WINDOWS_LEAF_SUBJECT_RDNS;
  const identityError = verifyLeafAndIntermediateIdentity(
    certs[0],
    certs[1],
    options.allowedPublishers,
    leafRdns
  );
  if (identityError !== null) return identityError;

  if (options.expectedVersion !== undefined) {
    return verifyPeVersionBinding(inspection.versionInfo, options.expectedVersion);
  }
  return null;
}
