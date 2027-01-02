import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getMyReportingStatus,
  submitContentReport,
  uploadReportScreenshot,
} from '../../../src/renderer/services/system/reporting/contentReportService';
import { useClientConfigStore } from '../../../src/renderer/stores/ui/clientConfigStore';
import { useUserStore } from '../../../src/renderer/stores/auth/userStore';
import * as apiClient from '../../../src/renderer/services/system/apiClient';
import { e2eeService } from '../../../src/renderer/services/e2ee/e2eeService';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const TARGET_ID = '44444444-4444-4444-8444-444444444444';

function setSupported(supported: boolean): void {
  useClientConfigStore.getState().setServerCapabilities({
    auth: { oauthProviders: [] },
    features: { contentReportingSupported: supported },
  });
}

describe('contentReportService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setSupported(true);
    useUserStore.setState({
      user: {
        id: USER_ID,
        username: 'reporter',
        email: 'reporter@example.test',
      } as ReturnType<typeof useUserStore.getState>['user'],
    });
    vi.spyOn(e2eeService, 'isInitialized', 'get').mockReturnValue(true);
  });

  it('fails closed with zero network requests when capability is false or missing', async () => {
    setSupported(false);
    const fetchSpy = vi.spyOn(apiClient, 'apiFetch');
    expect(await getMyReportingStatus()).toEqual({ ok: false, code: 'reporting_unsupported' });
    expect(await uploadReportScreenshot(new File(['img'], 'a.png', { type: 'image/png' }))).toEqual(
      { ok: false, code: 'reporting_unsupported' }
    );
    expect(
      await submitContentReport({
        contextType: 'channel',
        contextId: CHANNEL_ID,
        category: 'harassment',
        description: 'test',
        selectedMessages: [],
        screenshotDigests: [],
      })
    ).toEqual({ ok: false, code: 'reporting_unsupported' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('parses active, timeout, and revoked status responses', async () => {
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ status: 'timeout', timeout_until: '2027-02-01T00:00:00Z' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(await getMyReportingStatus()).toEqual({
      ok: true,
      status: 'timeout',
      timeoutUntil: '2027-02-01T00:00:00Z',
    });
  });

  it('maps screenshot upload success and 403/429 errors', async () => {
    const file = new File(['png'], 'shot.png', { type: 'image/png' });
    const jsonHeaders = { 'Content-Type': 'application/json' };
    vi.spyOn(apiClient, 'apiFetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ object_id: CHANNEL_ID, sha256: 'a'.repeat(64) }), {
          status: 201,
          headers: jsonHeaders,
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: 'reporting_suspended', timeout_until: '2027-02-01T00:00:00Z' }),
          { status: 403, headers: jsonHeaders }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'screenshot_quota_exceeded' }), {
          status: 429,
          headers: jsonHeaders,
        })
      );

    expect(await uploadReportScreenshot(file)).toEqual({
      ok: true,
      id: CHANNEL_ID,
      sha256: 'a'.repeat(64),
    });
    expect(await uploadReportScreenshot(file)).toEqual({
      ok: false,
      code: 'reporting_suspended',
      timeoutUntil: '2027-02-01T00:00:00Z',
    });
    expect(await uploadReportScreenshot(file)).toEqual({
      ok: false,
      code: 'screenshot_quota_exceeded',
    });
  });

  it('signs report/v1 envelope via e2eeService and handles 201 + 403/409', async () => {
    const signSpy = vi.spyOn(e2eeService, 'signReportEnvelope').mockResolvedValue('c2ln');
    const jsonHeaders = { 'Content-Type': 'application/json' };
    const fetchSpy = vi
      .spyOn(apiClient, 'apiFetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ key_version: 3 }), { status: 200, headers: jsonHeaders })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ report_id: 'rep-1', status: 'submitted' }), {
          status: 201,
          headers: jsonHeaders,
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ key_version: 3 }), { status: 200, headers: jsonHeaders })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'replayed_nonce' }), {
          status: 409,
          headers: jsonHeaders,
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ key_version: 3 }), { status: 200, headers: jsonHeaders })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'reporting_suspended' }), {
          status: 403,
          headers: jsonHeaders,
        })
      );

    const input = {
      contextType: 'channel' as const,
      contextId: CHANNEL_ID,
      targetUserId: TARGET_ID,
      category: 'harassment' as const,
      description: 'Targeted abuse',
      selectedMessages: [],
      screenshotDigests: [],
    };

    const okRes = await submitContentReport(input);
    expect(signSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      '/api/v1/reports',
      expect.objectContaining({ method: 'POST' }),
      expect.objectContaining({ authoritative: false, context: expect.any(Object) })
    );
    expect(okRes).toEqual({ ok: true, reportId: 'rep-1', status: 'submitted' });
    expect(await submitContentReport(input)).toEqual({ ok: false, code: 'replayed_nonce' });
    expect(await submitContentReport(input)).toEqual({
      ok: false,
      code: 'reporting_suspended',
      timeoutUntil: undefined,
    });
  });

  it('maps 401, 413, 429, 400, 500 submit errors and handles uninitialized E2EE', async () => {
    const jsonHeaders = { 'Content-Type': 'application/json' };
    const input = {
      contextType: 'server' as const,
      contextId: CHANNEL_ID,
      category: 'spam_automation' as const,
      description: 'Spam',
      selectedMessages: [],
      screenshotDigests: [],
    };
    vi.spyOn(e2eeService, 'signReportEnvelope').mockResolvedValue('c2ln');
    vi.spyOn(apiClient, 'apiFetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ key_version: 2 }), { status: 200, headers: jsonHeaders })
      )
      .mockResolvedValueOnce(new Response('{}', { status: 401, headers: jsonHeaders }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ key_version: 2 }), { status: 200, headers: jsonHeaders })
      )
      .mockResolvedValueOnce(new Response('{}', { status: 413, headers: jsonHeaders }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ key_version: 2 }), { status: 200, headers: jsonHeaders })
      )
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers: jsonHeaders }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ key_version: 2 }), { status: 200, headers: jsonHeaders })
      )
      .mockResolvedValueOnce(new Response('{}', { status: 400, headers: jsonHeaders }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ key_version: 2 }), { status: 200, headers: jsonHeaders })
      )
      .mockResolvedValueOnce(new Response('{}', { status: 500, headers: jsonHeaders }));

    expect((await submitContentReport(input)).ok).toBe(false);
    expect(await submitContentReport(input)).toEqual({ ok: false, code: 'request_too_large' });
    expect(await submitContentReport(input)).toEqual({ ok: false, code: 'rate_limited' });
    expect(await submitContentReport(input)).toEqual({ ok: false, code: 'invalid_request' });
    expect(await submitContentReport(input)).toEqual({ ok: false, code: 'unavailable' });

    vi.spyOn(e2eeService, 'isInitialized', 'get').mockReturnValue(false);
    expect(await submitContentReport(input)).toEqual({ ok: false, code: 'unavailable' });
  });

  it('handles revoked status and invalid screenshot upload status codes', async () => {
    const jsonHeaders = { 'Content-Type': 'application/json' };
    const file = new File(['png'], 'shot.png', { type: 'image/png' });
    vi.spyOn(apiClient, 'apiFetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'revoked' }), { status: 200, headers: jsonHeaders })
      )
      .mockResolvedValueOnce(new Response('{}', { status: 503, headers: jsonHeaders }))
      .mockResolvedValueOnce(new Response('{}', { status: 413, headers: jsonHeaders }))
      .mockResolvedValueOnce(new Response('{}', { status: 400, headers: jsonHeaders }));

    expect(await getMyReportingStatus()).toEqual({ ok: true, status: 'revoked' });
    expect(await getMyReportingStatus()).toEqual({ ok: false, code: 'unavailable' });
    expect(await uploadReportScreenshot(file)).toEqual({ ok: false, code: 'request_too_large' });
    expect(await uploadReportScreenshot(file)).toEqual({ ok: false, code: 'invalid_screenshot' });
  });

  it('normalizes null JSON error body on 403 without throwing', async () => {
    const jsonHeaders = { 'Content-Type': 'application/json' };
    const file = new File(['png'], 'shot.png', { type: 'image/png' });
    vi.spyOn(apiClient, 'apiFetch').mockResolvedValueOnce(
      new Response('null', { status: 403, headers: jsonHeaders })
    );
    expect(await uploadReportScreenshot(file)).toEqual({ ok: false, code: 'unavailable' });
  });
});
