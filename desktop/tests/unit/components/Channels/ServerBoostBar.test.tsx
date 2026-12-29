import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ServerBoostBar from '@/renderer/components/Channels/ServerBoostBar';
import type { Server } from '@/renderer/types/server';

const baseServer: Server = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Test Server',
  owner_id: '22222222-2222-4222-8222-222222222222',
  server_tier: 'groundspeed',
  allow_embedded_content: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

describe('ServerBoostBar', () => {
  it('hides on selfhost servers even if afterburner_pool_state is set', () => {
    const { container } = render(
      <ServerBoostBar
        server={{ ...baseServer, server_tier: 'selfhost', afterburner_pool_state: 'pledging' }}
        onOpenModal={vi.fn()}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('hides on unboosted groundspeed servers with no open Afterburner pool', () => {
    const { container } = render(
      <ServerBoostBar
        server={{ ...baseServer, server_tier: 'groundspeed', afterburner_pool_state: null }}
        onOpenModal={vi.fn()}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders on groundspeed server when an Afterburner pool is open', () => {
    const onOpenModal = vi.fn();
    render(
      <ServerBoostBar
        server={{ ...baseServer, server_tier: 'groundspeed', afterburner_pool_state: 'pledging' }}
        onOpenModal={onOpenModal}
      />
    );
    const btn = screen.getByTestId('server-boost-bar');
    expect(btn).toHaveTextContent('Afterburner Pool');
    expect(btn).toHaveTextContent('Pledging');
    fireEvent.click(btn);
    expect(onOpenModal).toHaveBeenCalledTimes(1);
  });

  it('renders on Mach 1, Mach 2, and Mach 3 servers and shows Afterburner sublabel when active', () => {
    const { rerender } = render(
      <ServerBoostBar server={{ ...baseServer, server_tier: 'mach1' }} onOpenModal={vi.fn()} />
    );
    expect(screen.getByTestId('server-boost-bar')).toHaveTextContent('Mach 1 Boosted');

    rerender(
      <ServerBoostBar
        server={{ ...baseServer, server_tier: 'mach2', afterburner_pool_state: 'active' }}
        onOpenModal={vi.fn()}
      />
    );
    expect(screen.getByTestId('server-boost-bar')).toHaveTextContent('Mach 2');
    expect(screen.getByTestId('server-boost-bar')).toHaveTextContent('Afterburner');

    rerender(
      <ServerBoostBar server={{ ...baseServer, server_tier: 'mach3' }} onOpenModal={vi.fn()} />
    );
    expect(screen.getByTestId('server-boost-bar')).toHaveTextContent('Mach 3 Boosted');
  });

  it('renders compact 44px icon-only button when compact is true', () => {
    const onOpenModal = vi.fn();
    render(
      <ServerBoostBar
        compact
        server={{ ...baseServer, server_tier: 'mach1' }}
        onOpenModal={onOpenModal}
      />
    );
    const btn = screen.getByTestId('server-boost-bar');
    expect(btn).toHaveClass('server-boost-bar--compact');
    expect(btn).toHaveAttribute('aria-label', 'Server Boost: Mach 1 Boosted');
    fireEvent.click(btn);
    expect(onOpenModal).toHaveBeenCalledTimes(1);
  });
});
