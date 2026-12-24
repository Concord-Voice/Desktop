import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { resetAllStores } from '../../helpers/store-helpers';
import { AuthenticatedMediaImage } from '@/renderer/components/common/AuthenticatedMediaImage';
import { useAuthenticatedMediaUrl } from '@/renderer/hooks/ui/useAuthenticatedMediaUrl';
import { useAuthStore } from '@/renderer/stores/auth/authStore';
import { useServerStore } from '@/renderer/stores/chat/serverStore';
import { useDMStore } from '@/renderer/stores/chat/dmStore';
import { gracefulReset, recoveryReset } from '@/renderer/services/system/resetService';
import { getApiBase, resetRuntimeServerBase } from '@/renderer/services/system/runtimeServerBase';
import { renderHook } from '@testing-library/react';

const imageBytes = new Uint8Array([137, 80, 78, 71]);
const createObjectURL = vi.fn(() => 'blob:media-integration');
const revokeObjectURL = vi.fn();

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());

beforeEach(() => {
  resetAllStores();
  resetRuntimeServerBase();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
});

afterEach(() => {
  server.resetHandlers();
  resetRuntimeServerBase();
  delete (URL as Partial<typeof URL>).createObjectURL;
  delete (URL as Partial<typeof URL>).revokeObjectURL;
});

describe('Identity media cache integration', () => {
  it('renders fallback instead of broken img while loading, then renders img once resolved', async () => {
    const iconPath = '/api/v1/media/server-icons/00000000-0000-4000-8000-000000000010';
    let releaseResponse: (() => void) | undefined;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    server.use(
      http.get(`${getApiBase()}${iconPath}`, async () => {
        await responseGate;
        return HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        });
      })
    );
    useAuthStore.getState().setAccessToken('session-1');

    render(
      <AuthenticatedMediaImage
        source={iconPath}
        alt="Test Server"
        fallback={<span data-testid="icon-fallback">T</span>}
      />
    );

    expect(screen.getByTestId('icon-fallback')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();

    releaseResponse?.();
    await waitFor(() => expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:media-integration'));
    expect(screen.queryByTestId('icon-fallback')).not.toBeInTheDocument();
  });

  it('evicts cached media on gracefulReset but preserves it on recoveryReset', async () => {
    const avatarPath = '/api/v1/media/avatars/00000000-0000-4000-8000-000000000020';
    server.use(
      http.get(`${getApiBase()}${avatarPath}`, () =>
        HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().setAccessToken('session-1');

    const view = renderHook(() => useAuthenticatedMediaUrl(avatarPath));
    await waitFor(() => expect(view.result.current).toBe('blob:media-integration'));

    act(() => recoveryReset());
    expect(view.result.current).toBe('blob:media-integration');
    expect(revokeObjectURL).not.toHaveBeenCalled();

    act(() => gracefulReset());
    expect(view.result.current).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:media-integration');
    view.unmount();
  });

  it('evicts server icon and banner when serverStore.removeServer is called', async () => {
    const serverId = '00000000-0000-4000-8000-000000000030';
    const iconPath = `/api/v1/media/server-icons/${serverId}`;
    server.use(
      http.get(`${getApiBase()}${iconPath}`, () =>
        HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().setAccessToken('session-1');

    const view = renderHook(() => useAuthenticatedMediaUrl(iconPath));
    await waitFor(() => expect(view.result.current).toBe('blob:media-integration'));

    act(() => useServerStore.getState().removeServer(serverId));
    expect(view.result.current).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:media-integration');
    view.unmount();
  });

  it('evicts group DM icon when dmStore.removeConversation or discardConversationView is called', async () => {
    const convId = '00000000-0000-4000-8000-000000000040';
    const dmIconPath = `/api/v1/media/dm-icons/${convId}`;
    server.use(
      http.get(`${getApiBase()}${dmIconPath}`, () =>
        HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().setAccessToken('session-1');

    const view = renderHook(() => useAuthenticatedMediaUrl(dmIconPath));
    await waitFor(() => expect(view.result.current).toBe('blob:media-integration'));

    act(() => useDMStore.getState().removeConversation(convId));
    expect(view.result.current).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:media-integration');
    view.unmount();
  });

  it('evicts group DM icon when dmStore.discardConversationView is called', async () => {
    const convId = '00000000-0000-4000-8000-000000000041';
    const dmIconPath = `/api/v1/media/dm-icons/${convId}`;
    server.use(
      http.get(`${getApiBase()}${dmIconPath}`, () =>
        HttpResponse.arrayBuffer(imageBytes.buffer as ArrayBuffer, {
          headers: { 'Content-Type': 'image/png' },
        })
      )
    );
    useAuthStore.getState().setAccessToken('session-1');

    const view = renderHook(() => useAuthenticatedMediaUrl(dmIconPath));
    await waitFor(() => expect(view.result.current).toBe('blob:media-integration'));

    act(() => useDMStore.getState().discardConversationView(convId));
    expect(view.result.current).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:media-integration');
    view.unmount();
  });

  it('keeps rendering img without src when AuthenticatedMediaImage has no fallback prop', () => {
    const iconPath = '/api/v1/media/server-icons/00000000-0000-4000-8000-000000000050';
    server.use(
      http.get(`${getApiBase()}${iconPath}`, () => new Promise(() => undefined))
    );
    useAuthStore.getState().setAccessToken('session-1');

    render(<AuthenticatedMediaImage source={iconPath} alt="No Fallback Server" />);
    const img = screen.getByRole('img', { name: 'No Fallback Server' });
    expect(img).not.toHaveAttribute('src');
  });
});
