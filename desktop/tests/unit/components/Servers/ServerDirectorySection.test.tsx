import { render, screen, fireEvent } from '../../../test-utils';
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../../mocks/server';
import { resetAllStores } from '../../../helpers/store-helpers';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import ServerDirectorySection from '@/renderer/components/Servers/ServerDirectorySection';
import type { ServerWithRole } from '@/renderer/types/server';

const API_BASE = 'http://localhost:8080';

beforeAll(() => server.listen({ onUnhandledFrame: 'bypass' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

const testServer: ServerWithRole = {
  id: 'srv-1',
  name: 'Flight Deck',
  owner_id: 'u-1',
  allow_embedded_content: false,
  role: 'owner',
  created_at: '2026-12-18T00:00:00Z',
  updated_at: '2026-12-18T00:00:00Z',
};

const baseConfig = {
  server_id: 'srv-1',
  is_listed: false,
  description: 'A friendly community',
  primary_language: 'en',
  tags: ['gaming'],
  keywords: ['co-op'],
  is_adults_only: false,
  is_nsfw: false,
  auto_nsfw: false,
  effective_nsfw: false,
  invite_code: null,
  listed_at: null,
  delisted_at: null,
  delisted_reason: null,
  updated_at: null,
};

describe('ServerDirectorySection', () => {
  beforeEach(() => {
    resetAllStores();
    useAuthStore.getState().setAccessToken('mock-token');
  });

  it('validates >= 2 tags when listing and updates live preview', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json({ directory: baseConfig })
      )
    );

    render(<ServerDirectorySection server={testServer} onSetUpVerification={vi.fn()} />);

    const listSwitch = await screen.findByRole('switch', { name: 'List in Airspace' });
    fireEvent.click(listSwitch);

    fireEvent.click(screen.getByRole('button', { name: 'Save Directory Settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 2 topic tags/i);

    fireEvent.click(screen.getByRole('button', { name: 'Community' }));
    expect(screen.getAllByText('Community').length).toBeGreaterThanOrEqual(2);
  });

  it('locks NSFW toggle when auto_nsfw is true and disables controls when TOS-delisted', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json({
          directory: {
            ...baseConfig,
            auto_nsfw: true,
            effective_nsfw: true,
            delisted_at: '2026-12-18T12:00:00Z',
            delisted_reason: 'Repeated spam',
          },
        })
      )
    );

    render(<ServerDirectorySection server={testServer} onSetUpVerification={vi.fn()} />);

    expect(
      await screen.findByText(/This server has been delisted from Airspace/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/Repeated spam/)).toBeInTheDocument();
    const nsfwSwitch = screen.getByRole('switch', { name: 'NSFW Server' });
    expect(nsfwSwitch).toBeChecked();
    expect(nsfwSwitch).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Save Directory Settings' })).toBeDisabled();
  });

  it('surfaces content-filter 400 error inline and supports invite rotation confirmation', async () => {
    server.use(
      http.get(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json({
          directory: {
            ...baseConfig,
            is_listed: true,
            tags: ['gaming', 'community'],
            invite_code: 'DIR111',
          },
        })
      ),
      http.put(`${API_BASE}/api/v1/servers/srv-1/directory`, () =>
        HttpResponse.json(
          {
            error: 'Description contains disallowed terms for Airspace.',
            code: 'directory_listing_disallowed',
          },
          { status: 400 }
        )
      ),
      http.post(`${API_BASE}/api/v1/servers/srv-1/directory/rotate-invite`, () =>
        HttpResponse.json({ invite_code: 'DIR222' })
      )
    );

    render(<ServerDirectorySection server={testServer} onSetUpVerification={vi.fn()} />);

    const desc = await screen.findByLabelText('Description');
    fireEvent.change(desc, { target: { value: 'Updated description' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Directory Settings' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Description contains disallowed terms for Airspace.'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Rotate Invite' }));
    const confirmBtns = screen.getAllByRole('button', { name: 'Rotate Invite' });
    fireEvent.click(confirmBtns[confirmBtns.length - 1]);
    expect(await screen.findByText('DIR222')).toBeInTheDocument();
  });
});
