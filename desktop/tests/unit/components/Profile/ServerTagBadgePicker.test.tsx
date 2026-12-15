import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ServerTagBadgePicker from '@/renderer/components/Profile/ServerTagBadgePicker';
import type { ServerWithRole } from '@/renderer/types/server';

const makeServer = (overrides: Partial<ServerWithRole>): ServerWithRole => ({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Alpha Server',
  owner_id: '99999999-9999-4999-8999-999999999999',
  allow_embedded_content: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  role: 'member',
  member_count: 5,
  online_count: 2,
  ...overrides,
});

describe('ServerTagBadgePicker', () => {
  it('shows privacy disclosure, None option, and only servers with active tags', () => {
    const onSelect = vi.fn();
    const servers = [
      makeServer({
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Tagged Server',
        server_tag: { text: 'APEX', icon: 'shield', color: 'cobalt' },
      }),
      makeServer({
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Untagged Server',
        server_tag: null,
      }),
    ];

    render(
      <ServerTagBadgePicker servers={servers} selectedBadgeServerId={null} onSelect={onSelect} />
    );

    expect(
      screen.getByText(/appears next to your name across all servers, DMs/i)
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/None \(no badge\)/i)).toBeChecked();
    expect(screen.getByText('Tagged Server')).toBeInTheDocument();
    expect(screen.queryByText('Untagged Server')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Tagged Server'));
    expect(onSelect).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111');
  });

  it('shows paused state with Clear badge action when badge_server_id is set on a downgraded server', () => {
    const onSelect = vi.fn();
    const downgradedId = '33333333-3333-4333-8333-333333333333';
    const servers = [makeServer({ id: downgradedId, name: 'Downgraded Server', server_tag: null })];

    render(
      <ServerTagBadgePicker
        servers={servers}
        selectedBadgeServerId={downgradedId}
        savedBadgeServerId={downgradedId}
        activeServerTag={null}
        onSelect={onSelect}
      />
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      /Paused.*Downgraded Server.*below Mach 2/i
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear badge' }));
    expect(onSelect).toHaveBeenCalledWith(null);
  });
});
