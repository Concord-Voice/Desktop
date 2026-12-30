import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ServerTagEditor from '@/renderer/components/Servers/ServerTagEditor';

describe('ServerTagEditor', () => {
  it('allows editing text, icon, color, and removing tag when Mach 2+ entitled', () => {
    const onChangeDraft = vi.fn();
    const onRemoveTag = vi.fn();

    render(
      <ServerTagEditor
        savedTag={{ text: 'APEX', icon: 'shield', color: 'cobalt' }}
        draft={{ text: 'APEX', icon: 'shield', color: 'cobalt' }}
        dirty={false}
        allowServerTag={true}
        canManageServer={true}
        onChangeDraft={onChangeDraft}
        onRemoveTag={onRemoveTag}
      />
    );

    const input = screen.getByLabelText('Tag Text');
    expect(input).not.toBeDisabled();
    fireEvent.change(input, { target: { value: 'CORE' } });
    expect(onChangeDraft).toHaveBeenCalledWith({ text: 'CORE', icon: 'shield', color: 'cobalt' });

    fireEvent.click(screen.getByRole('button', { name: 'Crown' }));
    expect(onChangeDraft).toHaveBeenCalledWith({ text: 'APEX', icon: 'crown', color: 'cobalt' });

    fireEvent.click(screen.getByRole('button', { name: 'Violet' }));
    expect(onChangeDraft).toHaveBeenCalledWith({ text: 'APEX', icon: 'shield', color: 'violet' });

    fireEvent.click(screen.getByRole('button', { name: 'Remove Tag' }));
    expect(onRemoveTag).toHaveBeenCalledTimes(1);
  });

  it('shows one locked row below Mach 2 while keeping removal available for a saved tag', () => {
    const onRemoveTag = vi.fn();
    render(
      <ServerTagEditor
        savedTag={{ text: 'APEX', icon: 'shield', color: 'cobalt' }}
        draft={{ text: 'APEX', icon: 'shield', color: 'cobalt' }}
        dirty={false}
        allowServerTag={false}
        canManageServer={true}
        onChangeDraft={vi.fn()}
        onRemoveTag={onRemoveTag}
      />
    );

    expect(screen.getByText('Requires Mach 2')).toBeInTheDocument();
    expect(screen.getByText('APEX')).toBeInTheDocument();
    expect(screen.queryByLabelText('Tag Text')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Crown' })).not.toBeInTheDocument();

    const removeBtn = screen.getByRole('button', { name: 'Remove saved tag' });
    expect(removeBtn).not.toBeDisabled();
    fireEvent.click(removeBtn);
    expect(onRemoveTag).toHaveBeenCalledTimes(1);
  });

  it('keeps removal available on a downgraded server when read payload suppressed server_tag to null', () => {
    const onRemoveTag = vi.fn();
    render(
      <ServerTagEditor
        savedTag={null}
        draft={null}
        dirty={false}
        allowServerTag={false}
        canManageServer={true}
        onChangeDraft={vi.fn()}
        onRemoveTag={onRemoveTag}
      />
    );

    const removeBtn = screen.getByRole('button', { name: 'Remove saved tag' });
    expect(removeBtn).not.toBeDisabled();
    fireEvent.click(removeBtn);
    expect(onRemoveTag).toHaveBeenCalledTimes(1);
  });
});
