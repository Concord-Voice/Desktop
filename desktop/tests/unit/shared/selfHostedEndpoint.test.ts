import { describe, expect, it } from 'vitest';
import { normalizeSelfHostedEndpoint } from '../../../src/shared/selfHostedEndpoint';

describe('normalizeSelfHostedEndpoint', () => {
  it('accepts domains, local-only names, IPv4, bracketed IPv6, and bare IPv6', () => {
    expect(normalizeSelfHostedEndpoint('voice.example.com')).toEqual({
      ok: true,
      apiBase: 'https://voice.example.com',
      hostname: 'voice.example.com',
      effectivePort: 443,
      hasExplicitPort: false,
    });
    expect(normalizeSelfHostedEndpoint('voice.home.arpa')).toMatchObject({
      ok: true,
      apiBase: 'https://voice.home.arpa',
      effectivePort: 443,
    });
    expect(normalizeSelfHostedEndpoint('concord.local')).toMatchObject({
      ok: true,
      apiBase: 'https://concord.local',
    });
    expect(normalizeSelfHostedEndpoint('concord')).toMatchObject({
      ok: true,
      apiBase: 'https://concord',
    });
    expect(normalizeSelfHostedEndpoint('192.168.1.20')).toMatchObject({
      ok: true,
      apiBase: 'https://192.168.1.20',
      effectivePort: 443,
    });
    expect(normalizeSelfHostedEndpoint('[fd00::20]')).toMatchObject({
      ok: true,
      apiBase: 'https://[fd00::20]',
      effectivePort: 443,
    });
    expect(normalizeSelfHostedEndpoint('fd00::20')).toMatchObject({
      ok: true,
      apiBase: 'https://[fd00::20]',
      effectivePort: 443,
    });
    expect(normalizeSelfHostedEndpoint({ url: 'fd00::20', port: '8443' })).toEqual({
      ok: true,
      apiBase: 'https://[fd00::20]:8443',
      hostname: '[fd00::20]',
      effectivePort: 8443,
      hasExplicitPort: true,
    });
    expect(normalizeSelfHostedEndpoint('http://127.0.0.1:8080')).toMatchObject({
      ok: true,
      apiBase: 'http://127.0.0.1:8080',
      effectivePort: 8080,
    });
    expect(normalizeSelfHostedEndpoint('http://[::1]:8080')).toMatchObject({
      ok: true,
      apiBase: 'http://[::1]:8080',
      effectivePort: 8080,
    });
  });

  it('strips default ports and accepts matching explicit + separate ports', () => {
    expect(normalizeSelfHostedEndpoint('https://voice.example.com:443')).toEqual({
      ok: true,
      apiBase: 'https://voice.example.com',
      hostname: 'voice.example.com',
      effectivePort: 443,
      hasExplicitPort: false,
    });
    expect(normalizeSelfHostedEndpoint({ url: 'voice.example.com', port: '443' })).toMatchObject({
      ok: true,
      apiBase: 'https://voice.example.com',
      effectivePort: 443,
    });
    expect(
      normalizeSelfHostedEndpoint({ url: 'https://voice.example.com:8443', port: '8443' })
    ).toMatchObject({
      ok: true,
      apiBase: 'https://voice.example.com:8443',
      effectivePort: 8443,
      hasExplicitPort: true,
    });
    expect(normalizeSelfHostedEndpoint('http://localhost:80')).toMatchObject({
      ok: true,
      apiBase: 'http://localhost',
      effectivePort: 80,
    });
  });

  it('detects URL vs port conflicts including explicit default port :443', () => {
    expect(
      normalizeSelfHostedEndpoint({ url: 'https://voice.example.com:443', port: '8443' })
    ).toMatchObject({
      ok: false,
      code: 'port_conflict',
    });
    expect(
      normalizeSelfHostedEndpoint({ url: 'https://voice.example.com:8443', port: '9443' })
    ).toMatchObject({
      ok: false,
      code: 'port_conflict',
    });
  });

  it('refuses invalid ports, unsafe schemes, credentials, non-loopback HTTP, and overlong hosts', () => {
    for (const badPort of ['0', '65536', '0443', '-1', 'abc', '443a']) {
      expect(
        normalizeSelfHostedEndpoint({ url: 'voice.example.com', port: badPort })
      ).toMatchObject({
        ok: false,
        code: 'invalid_port',
      });
    }
    expect(normalizeSelfHostedEndpoint('http://192.168.1.20')).toMatchObject({
      ok: false,
      code: 'https_required',
    });
    expect(normalizeSelfHostedEndpoint('http://voice.example.com')).toMatchObject({
      ok: false,
      code: 'https_required',
    });
    expect(normalizeSelfHostedEndpoint('https://user:pass@voice.example.com')).toMatchObject({
      ok: false,
      code: 'credentials_not_allowed',
    });
    expect(normalizeSelfHostedEndpoint('ftp://voice.example.com')).toMatchObject({
      ok: false,
      code: 'unsupported_scheme',
    });
    expect(normalizeSelfHostedEndpoint(`${'a'.repeat(254)}.example.com`)).toMatchObject({
      ok: false,
      code: 'invalid_url',
    });
    expect(normalizeSelfHostedEndpoint('voice.example.com\\@evil.com')).toMatchObject({
      ok: false,
      code: 'invalid_url',
    });
  });
});
