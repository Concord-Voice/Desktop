// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  fetchPilotSig,
  installPilotTicketInterceptor,
  isAllowedR2PresignedUrl,
  mintPilotUpdateTicket,
  PilotTicketError,
  type PilotFetch,
  type PilotNetSession,
  type PilotRedirectRequest,
  type PilotRequestFactory,
} from '../../../src/main/pilotUpdateTicket';
import type { UpdateChannel } from '../../../src/shared/updateChannel';
import {
  PILOT_TICKET_ENDPOINT_URL,
  PILOT_TICKET_HEADER,
  PILOT_UPDATE_ENDPOINT_URL,
} from '../../../src/shared/updateEndpoint';

describe('pilotUpdateTicket', () => {
  describe('isAllowedR2PresignedUrl', () => {
    it('accepts https *.r2.cloudflarestorage.com URLs and rejects others', () => {
      expect(
        isAllowedR2PresignedUrl(
          'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/bucket/pilot-mac.yml?X-Amz-Expires=60'
        )
      ).toBe(true);
      expect(isAllowedR2PresignedUrl('http://acct.r2.cloudflarestorage.com/bucket/a')).toBe(false);
      expect(
        isAllowedR2PresignedUrl('https://user:pass@acct.r2.cloudflarestorage.com/bucket/a') // pragma: allowlist secret -- trufflehog:ignore
      ).toBe(false);
      expect(isAllowedR2PresignedUrl('https://acct.r2.cloudflarestorage.com:8443/bucket/a')).toBe(
        false
      );
      expect(isAllowedR2PresignedUrl('https://r2.cloudflarestorage.com/bucket/a')).toBe(false);
      expect(isAllowedR2PresignedUrl('https://evil.example.com/bucket/a')).toBe(false);
      expect(isAllowedR2PresignedUrl('not-a-url')).toBe(false);
    });
  });

  describe('mintPilotUpdateTicket', () => {
    it('classifies missing token as PilotTicketError("unauthenticated") without calling fetch', async () => {
      const fetchFn = vi.fn() as unknown as PilotFetch;
      await expect(mintPilotUpdateTicket(fetchFn, () => null)).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof PilotTicketError &&
          err.kind === 'unauthenticated' &&
          err.status === undefined &&
          /active SaaS session/.test(err.message)
      );
      await expect(mintPilotUpdateTicket(fetchFn, () => '')).rejects.toSatisfy(
        (err: unknown) => err instanceof PilotTicketError && err.kind === 'unauthenticated'
      );
      expect(fetchFn).not.toHaveBeenCalled();
    });

    it('POSTs to the ticket endpoint with Bearer auth and returns the ticket', async () => {
      const fetchFn = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ ticket: 'a'.repeat(64), expires_in: 60 }),
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as PilotFetch;

      const ticket = await mintPilotUpdateTicket(fetchFn, () => 'jwt-token-123');
      expect(ticket).toBe('a'.repeat(64));
      expect(fetchFn).toHaveBeenCalledWith(
        PILOT_TICKET_ENDPOINT_URL,
        expect.objectContaining({
          method: 'POST',
          headers: { Authorization: 'Bearer jwt-token-123' },
          cache: 'no-store',
          redirect: 'error',
        })
      );
    });

    it('forwards extra attestation headers while preserving Authorization', async () => {
      const fetchFn = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ ticket: 'b'.repeat(64), expires_in: 60 }),
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as PilotFetch;

      const ticket = await mintPilotUpdateTicket(
        fetchFn,
        () => 'jwt-token-123',
        () => ({
          'X-Attestation-Token': 'att-tok',
          'X-Session-ID': 'sess-1',
          'X-Machine-Id': 'mach-1',
          Authorization: 'Bearer attacker-override',
        })
      );
      expect(ticket).toBe('b'.repeat(64));
      expect(fetchFn).toHaveBeenCalledWith(
        PILOT_TICKET_ENDPOINT_URL,
        expect.objectContaining({
          method: 'POST',
          headers: {
            'X-Attestation-Token': 'att-tok',
            'X-Session-ID': 'sess-1',
            'X-Machine-Id': 'mach-1',
            Authorization: 'Bearer jwt-token-123',
          },
        })
      );
    });

    it('classifies HTTP 401 as PilotTicketError("unauthenticated")', async () => {
      const fetch401 = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        headers: { get: () => null },
        json: async () => ({ error: 'expired' }),
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as PilotFetch;

      await expect(mintPilotUpdateTicket(fetch401, () => 'tok')).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof PilotTicketError && err.kind === 'unauthenticated' && err.status === 401
      );
    });

    it.each([
      ['top-level code', { code: 'PILOT_ACCESS_DENIED' }],
      ['nested error.code', { error: { code: 'PILOT_ACCESS_DENIED' } }],
    ])(
      'classifies HTTP 403 with %s PILOT_ACCESS_DENIED as PilotTicketError("ineligible")',
      async (_label, body) => {
        const fetch403 = vi.fn().mockResolvedValue({
          ok: false,
          status: 403,
          headers: { get: () => null },
          json: async () => body,
          arrayBuffer: async () => new ArrayBuffer(0),
        }) as unknown as PilotFetch;

        await expect(mintPilotUpdateTicket(fetch403, () => 'tok')).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof PilotTicketError &&
            err.kind === 'ineligible' &&
            err.status === 403 &&
            err.code === 'PILOT_ACCESS_DENIED'
        );
      }
    );

    it.each([
      ['empty object', async () => ({})],
      ['non-pilot error code', async () => ({ code: 'ATTESTATION_REQUIRED' })],
      [
        'invalid JSON body',
        async () => {
          throw new SyntaxError('Unexpected token');
        },
      ],
    ])(
      'classifies HTTP 403 without PILOT_ACCESS_DENIED (%s) as PilotTicketError("transient")',
      async (_label, jsonImpl) => {
        const fetch403 = vi.fn().mockResolvedValue({
          ok: false,
          status: 403,
          headers: { get: () => null },
          json: jsonImpl,
          arrayBuffer: async () => new ArrayBuffer(0),
        }) as unknown as PilotFetch;

        await expect(mintPilotUpdateTicket(fetch403, () => 'tok')).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof PilotTicketError && err.kind === 'transient' && err.status === 403
        );
      }
    );

    it.each([500, 503])('classifies HTTP %i as PilotTicketError("transient")', async (status) => {
      const fetchErr = vi.fn().mockResolvedValue({
        ok: false,
        status,
        headers: { get: () => null },
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as PilotFetch;

      await expect(mintPilotUpdateTicket(fetchErr, () => 'tok')).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof PilotTicketError && err.kind === 'transient' && err.status === status
      );
    });

    it('classifies fetch rejection, invalid JSON, or missing ticket as PilotTicketError("transient")', async () => {
      const fetchThrows = vi
        .fn()
        .mockRejectedValue(new Error('ECONNRESET')) as unknown as PilotFetch;
      await expect(mintPilotUpdateTicket(fetchThrows, () => 'tok')).rejects.toSatisfy(
        (err: unknown) => err instanceof PilotTicketError && err.kind === 'transient'
      );

      const fetchBadJson = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => {
          throw new SyntaxError('bad json');
        },
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as PilotFetch;
      await expect(mintPilotUpdateTicket(fetchBadJson, () => 'tok')).rejects.toSatisfy(
        (err: unknown) => err instanceof PilotTicketError && err.kind === 'transient'
      );

      const fetchEmpty = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as PilotFetch;
      await expect(mintPilotUpdateTicket(fetchEmpty, () => 'tok')).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof PilotTicketError &&
          err.kind === 'transient' &&
          /missing ticket/.test(err.message)
      );
    });
  });

  describe('installPilotTicketInterceptor', () => {
    function setup(
      channel: UpdateChannel,
      mintTicket: () => Promise<string>,
      onMintError?: (err: PilotTicketError) => void
    ) {
      let registeredFilter: { urls: string[] } | undefined;
      let registeredListener:
        | ((
            details: { url: string; requestHeaders: Record<string, string> },
            cb: (res: { cancel?: boolean; requestHeaders?: Record<string, string> }) => void
          ) => void)
        | undefined;
      const netSession: PilotNetSession = {
        webRequest: {
          onBeforeSendHeaders(filter, listener) {
            registeredFilter = filter;
            registeredListener = listener;
          },
        },
      };
      installPilotTicketInterceptor(netSession, () => channel, mintTicket, onMintError);
      return { registeredFilter, registeredListener: registeredListener! };
    }

    it('injects X-Pilot-Update-Ticket on pilot asset URLs and strips it on R2 redirects', async () => {
      const mint = vi.fn().mockResolvedValue('ticket-1');
      const { registeredFilter, registeredListener } = setup('pilot', mint);
      expect(registeredFilter).toEqual({ urls: ['*://*/*'] });

      // Hop 1: pilot asset request gets a fresh ticket
      const hop1 = await new Promise<{ cancel?: boolean; requestHeaders?: Record<string, string> }>(
        (resolve) => {
          registeredListener(
            {
              url: `${PILOT_UPDATE_ENDPOINT_URL}/pilot-mac.yml`,
              requestHeaders: { Accept: '*/*' },
            },
            resolve
          );
        }
      );
      expect(hop1.cancel).toBeUndefined();
      expect(hop1.requestHeaders?.[PILOT_TICKET_HEADER]).toBe('ticket-1');

      // Hop 2: 302 redirect to R2 strips any X-Pilot-Update-Ticket header
      const hop2 = await new Promise<{ cancel?: boolean; requestHeaders?: Record<string, string> }>(
        (resolve) => {
          registeredListener(
            {
              url: 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/bucket/pilot-mac.yml',
              requestHeaders: {
                Accept: '*/*',
                'x-pilot-update-ticket': 'ticket-1',
              },
            },
            resolve
          );
        }
      );
      expect(hop2.requestHeaders?.[PILOT_TICKET_HEADER]).toBeUndefined();
      expect(hop2.requestHeaders?.['x-pilot-update-ticket']).toBeUndefined();

      // Ticket endpoint with query string must NOT trigger ticket injection
      const ticketWithQuery = await new Promise<{
        cancel?: boolean;
        requestHeaders?: Record<string, string>;
      }>((resolve) => {
        registeredListener(
          {
            url: `${PILOT_TICKET_ENDPOINT_URL}?retry=1`,
            requestHeaders: { Accept: '*/*' },
          },
          resolve
        );
      });
      expect(ticketWithQuery.requestHeaders?.[PILOT_TICKET_HEADER]).toBeUndefined();
      expect(mint).toHaveBeenCalledTimes(1);
    });

    it('cancels the request fail-closed and passes classified PilotTicketError to onMintError', async () => {
      const ineligibleErr = new PilotTicketError(
        'ineligible',
        'Pilot updates are not available for this account',
        403,
        'PILOT_ACCESS_DENIED'
      );
      const onMintError = vi.fn();
      const mint = vi.fn().mockRejectedValue(ineligibleErr);
      const { registeredListener } = setup('pilot', mint, onMintError);
      const res = await new Promise<{ cancel?: boolean; requestHeaders?: Record<string, string> }>(
        (resolve) => {
          registeredListener(
            {
              url: `${PILOT_UPDATE_ENDPOINT_URL}/pilot-mac.yml`,
              requestHeaders: {},
            },
            resolve
          );
        }
      );
      expect(res.cancel).toBe(true);
      expect(onMintError).toHaveBeenCalledTimes(1);
      expect(onMintError).toHaveBeenCalledWith(ineligibleErr);
    });

    it('wraps non-PilotTicketError rejections as transient in onMintError and cancels fail-closed', async () => {
      const onMintError = vi.fn();
      const mint = vi.fn().mockRejectedValue(new Error('unexpected failure'));
      const { registeredListener } = setup('pilot', mint, onMintError);
      const res = await new Promise<{ cancel?: boolean; requestHeaders?: Record<string, string> }>(
        (resolve) => {
          registeredListener(
            {
              url: `${PILOT_UPDATE_ENDPOINT_URL}/pilot-mac.yml`,
              requestHeaders: {},
            },
            resolve
          );
        }
      );
      expect(res.cancel).toBe(true);
      expect(onMintError).toHaveBeenCalledTimes(1);
      const reported = onMintError.mock.calls[0]?.[0];
      expect(reported).toBeInstanceOf(PilotTicketError);
      expect(reported.kind).toBe('transient');
    });

    it.each(['stable', 'prerelease'] as const)(
      'does not mint tickets and strips X-Pilot-Update-Ticket when active channel is %s',
      async (channel) => {
        const mint = vi.fn().mockResolvedValue('should-not-run');
        const { registeredListener } = setup(channel, mint);
        const res = await new Promise<{
          cancel?: boolean;
          requestHeaders?: Record<string, string>;
        }>((resolve) => {
          registeredListener(
            {
              url: `${PILOT_UPDATE_ENDPOINT_URL}/pilot-mac.yml`,
              requestHeaders: { [PILOT_TICKET_HEADER]: 'stale-ticket', Accept: '*/*' },
            },
            resolve
          );
        });
        expect(res.cancel).toBeUndefined();
        expect(res.requestHeaders?.[PILOT_TICKET_HEADER]).toBeUndefined();
        expect(mint).not.toHaveBeenCalled();
      }
    );
  });

  describe('fetchPilotSig', () => {
    function makeRedirectRequestFactory(
      onEnd: (req: EventEmitter & { headers: Record<string, string>; aborted: boolean }) => void
    ): { factory: PilotRequestFactory; headers: Record<string, string>; aborted: () => boolean } {
      const state = { headers: {} as Record<string, string>, aborted: false };
      const factory: PilotRequestFactory = () => {
        const ee = new EventEmitter() as EventEmitter &
          PilotRedirectRequest & { headers: Record<string, string>; aborted: boolean };
        ee.headers = state.headers;
        ee.aborted = false;
        ee.setHeader = (name: string, value: string) => {
          state.headers[name] = value;
        };
        ee.abort = () => {
          state.aborted = true;
          ee.aborted = true;
        };
        ee.end = () => {
          queueMicrotask(() => onEnd(ee));
        };
        return ee;
      };
      return { factory, headers: state.headers, aborted: () => state.aborted };
    }

    it('captures 302 via net.request redirect event, aborts hop1, and fetches R2 with zero headers', async () => {
      const r2Url =
        'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/bucket/app.AppImage.sig?X-Amz-Expires=60';
      const sigBytes = new Uint8Array([1, 2, 3, 4]).buffer;
      const reqMock = makeRedirectRequestFactory((ee) => {
        ee.emit('redirect', 302, 'GET', r2Url);
      });
      const fetchFn = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({}),
        arrayBuffer: async () => sigBytes,
      }) as unknown as PilotFetch;

      const res = await fetchPilotSig(
        `${PILOT_UPDATE_ENDPOINT_URL}/app.AppImage.sig`,
        fetchFn,
        async () => 'sig-ticket',
        reqMock.factory
      );
      expect(res.ok).toBe(true);
      expect(await res.arrayBuffer()).toBe(sigBytes);
      expect(reqMock.aborted()).toBe(true);
      expect(reqMock.headers[PILOT_TICKET_HEADER]).toBe('sig-ticket');
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(fetchFn).toHaveBeenCalledWith(
        r2Url,
        expect.objectContaining({
          method: 'GET',
          credentials: 'omit',
          redirect: 'error',
        })
      );
      const secondCallInit = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1];
      expect(secondCallInit.headers).toBeUndefined();
    });

    it('rejects redirects to non-R2 hosts', async () => {
      const reqMock = makeRedirectRequestFactory((ee) => {
        ee.emit('redirect', 302, 'GET', 'https://attacker.example.com/evil.sig');
      });
      const fetchFn = vi.fn() as unknown as PilotFetch;

      const res = await fetchPilotSig(
        `${PILOT_UPDATE_ENDPOINT_URL}/app.AppImage.sig`,
        fetchFn,
        async () => 'sig-ticket',
        reqMock.factory
      );
      expect(res.ok).toBe(false);
      expect(res.status).toBe(403);
      expect(reqMock.aborted()).toBe(true);
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });
});
