import React from 'react';
import { render, screen, fireEvent, within } from '../../../test-utils';

vi.mock('@/renderer/components/Permissions/PermissionGrid.css', () => ({}));

import PermissionGrid from '@/renderer/components/Permissions/PermissionGrid';
import {
  PERMISSION_CATEGORIES,
  type PermissionCategory,
} from '@/renderer/utils/policy/permissions';

// Find the first permission bit from the categories for testing
const firstPerm = PERMISSION_CATEGORIES[0].permissions[0];
const firstBit = firstPerm.bit;

describe('PermissionGrid', () => {
  const mockOnChange = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- Role mode ---

  describe('role mode', () => {
    it('renders all permission categories', () => {
      render(<PermissionGrid value={0n} onChange={mockOnChange} />);
      for (const cat of PERMISSION_CATEGORIES) {
        expect(screen.getByText(cat.name)).toBeInTheDocument();
      }
    });

    it('renders permission labels and descriptions', () => {
      render(<PermissionGrid value={0n} onChange={mockOnChange} />);
      expect(screen.getByText(firstPerm.label)).toBeInTheDocument();
      expect(screen.getByText(firstPerm.description)).toBeInTheDocument();
    });

    it('renders toggle switches with aria attributes', () => {
      render(<PermissionGrid value={0n} onChange={mockOnChange} />);
      const switches = screen.getAllByRole('switch');
      expect(switches.length).toBeGreaterThan(0);
      // First switch should be unchecked when bit is not set
      expect(switches[0]).toHaveAttribute('aria-checked', 'false');
    });

    it('shows active toggle when permission bit is set', () => {
      render(<PermissionGrid value={firstBit} onChange={mockOnChange} />);
      const switches = screen.getAllByRole('switch');
      expect(switches[0]).toHaveAttribute('aria-checked', 'true');
    });

    it('calls onChange to toggle a permission on', () => {
      render(<PermissionGrid value={0n} onChange={mockOnChange} />);
      const switches = screen.getAllByRole('switch');
      fireEvent.click(switches[0]);
      // Should set the bit (OR with the bit)
      expect(mockOnChange).toHaveBeenCalledWith(firstBit);
    });

    it('calls onChange to toggle a permission off', () => {
      render(<PermissionGrid value={firstBit} onChange={mockOnChange} />);
      const switches = screen.getAllByRole('switch');
      fireEvent.click(switches[0]);
      // Should clear the bit (AND NOT the bit)
      expect(mockOnChange).toHaveBeenCalledWith(0n);
    });

    it('does not call onChange when disabled', () => {
      render(<PermissionGrid value={0n} onChange={mockOnChange} disabled />);
      const switches = screen.getAllByRole('switch');
      fireEvent.click(switches[0]);
      expect(mockOnChange).not.toHaveBeenCalled();
    });

    it('toggles on Enter keypress', () => {
      render(<PermissionGrid value={0n} onChange={mockOnChange} />);
      const switches = screen.getAllByRole('switch');
      fireEvent.keyDown(switches[0], { key: 'Enter' });
      expect(mockOnChange).toHaveBeenCalled();
    });

    it('toggles on Space keypress', () => {
      render(<PermissionGrid value={0n} onChange={mockOnChange} />);
      const switches = screen.getAllByRole('switch');
      fireEvent.keyDown(switches[0], { key: ' ' });
      expect(mockOnChange).toHaveBeenCalled();
    });

    it('does not toggle on other keys', () => {
      render(<PermissionGrid value={0n} onChange={mockOnChange} />);
      const switches = screen.getAllByRole('switch');
      fireEvent.keyDown(switches[0], { key: 'Tab' });
      expect(mockOnChange).not.toHaveBeenCalled();
    });
  });

  // --- Override mode ---

  describe('override mode', () => {
    const mockOnDenyChange = vi.fn();

    beforeEach(() => {
      mockOnDenyChange.mockClear();
    });

    const renderOverride = (props: Partial<React.ComponentProps<typeof PermissionGrid>> = {}) =>
      render(
        <PermissionGrid
          value={0n}
          onChange={mockOnChange}
          mode="override"
          deny={0n}
          onDenyChange={mockOnDenyChange}
          {...props}
        />
      );

    const rowCount = PERMISSION_CATEGORIES.flatMap((c) => c.permissions).length;
    const groupOf = (label: string): HTMLElement => screen.getByRole('radiogroup', { name: label });
    const radio = (label: string, option: 'Allow' | 'Inherit' | 'Deny'): HTMLElement =>
      within(groupOf(label)).getByRole('radio', { name: option });

    it('renders one radio group per row with Allow, Inherit and Deny radios', () => {
      renderOverride();
      const groups = screen.getAllByRole('radiogroup');
      expect(groups).toHaveLength(rowCount);
      for (const group of groups) {
        const radios = within(group).getAllByRole('radio');
        expect(radios.map((r) => r.textContent)).toEqual(['✓Allow', '–Inherit', '✕Deny']);
      }
    });

    it('names each group by its label and describes it by its description', () => {
      renderOverride();
      const describedBy = groupOf(firstPerm.label).getAttribute('aria-describedby') as string;
      expect(document.getElementById(describedBy.split(' ')[0])).toHaveTextContent(
        firstPerm.description
      );
    });

    it('checks Allow when the bit is set in allow', () => {
      const { container } = renderOverride({ value: firstBit });
      expect(radio(firstPerm.label, 'Allow')).toHaveAttribute('aria-checked', 'true');
      expect(radio(firstPerm.label, 'Inherit')).toHaveAttribute('aria-checked', 'false');
      expect(radio(firstPerm.label, 'Deny')).toHaveAttribute('aria-checked', 'false');
      expect(container.querySelectorAll('.permission-tristate-btn.allow-active')).toHaveLength(1);
    });

    it('checks Deny when the bit is set in deny', () => {
      const { container } = renderOverride({ deny: firstBit });
      expect(radio(firstPerm.label, 'Deny')).toHaveAttribute('aria-checked', 'true');
      expect(container.querySelectorAll('.permission-tristate-btn.deny-active')).toHaveLength(1);
    });

    it('checks Deny when the bit is in both masks (deny wins)', () => {
      renderOverride({ value: firstBit, deny: firstBit });
      expect(radio(firstPerm.label, 'Deny')).toHaveAttribute('aria-checked', 'true');
      expect(radio(firstPerm.label, 'Allow')).toHaveAttribute('aria-checked', 'false');
    });

    it('checks Inherit when the bit is in neither mask', () => {
      const { container } = renderOverride();
      expect(radio(firstPerm.label, 'Inherit')).toHaveAttribute('aria-checked', 'true');
      expect(container.querySelectorAll('.permission-tristate-btn.neutral-active')).toHaveLength(
        rowCount
      );
    });

    it('clicking Allow sets the allow bit and clears deny', () => {
      renderOverride({ deny: firstBit });
      fireEvent.click(radio(firstPerm.label, 'Allow'));
      expect(mockOnChange).toHaveBeenCalledWith(firstBit);
      expect(mockOnDenyChange).toHaveBeenCalledWith(0n);
    });

    it('clicking Deny sets the deny bit and clears allow', () => {
      renderOverride({ value: firstBit });
      fireEvent.click(radio(firstPerm.label, 'Deny'));
      expect(mockOnChange).toHaveBeenCalledWith(0n);
      expect(mockOnDenyChange).toHaveBeenCalledWith(firstBit);
    });

    it('clicking Inherit clears both allow and deny', () => {
      renderOverride({ value: firstBit });
      fireEvent.click(radio(firstPerm.label, 'Inherit'));
      expect(mockOnChange).toHaveBeenCalledWith(0n);
      expect(mockOnDenyChange).toHaveBeenCalledWith(0n);
    });

    it('clicking the checked Allow keeps it allowed (it no longer toggles off)', () => {
      renderOverride({ value: firstBit });
      fireEvent.click(radio(firstPerm.label, 'Allow'));
      expect(mockOnChange).toHaveBeenCalledWith(firstBit);
      expect(mockOnDenyChange).toHaveBeenCalledWith(0n);
    });

    it('clicking the checked Deny keeps it denied (it no longer toggles off)', () => {
      renderOverride({ deny: firstBit });
      fireEvent.click(radio(firstPerm.label, 'Deny'));
      expect(mockOnChange).toHaveBeenCalledWith(0n);
      expect(mockOnDenyChange).toHaveBeenCalledWith(firstBit);
    });

    it('leaves bits the grid has no row for as they were', () => {
      const unknownAllow = 1n << 50n;
      const unknownDeny = 1n << 51n;
      renderOverride({ value: unknownAllow, deny: unknownDeny });
      fireEvent.click(radio(firstPerm.label, 'Allow'));
      expect(mockOnChange).toHaveBeenCalledWith(unknownAllow | firstBit);
      expect(mockOnDenyChange).toHaveBeenCalledWith(unknownDeny);
    });

    it('does not call handlers when disabled', () => {
      renderOverride({ disabled: true });
      const allow = radio(firstPerm.label, 'Allow');
      expect(allow).toBeDisabled();
      fireEvent.click(allow);
      expect(mockOnChange).not.toHaveBeenCalled();
      expect(mockOnDenyChange).not.toHaveBeenCalled();
    });

    it('marks the group aria-disabled when disabled', () => {
      renderOverride({ disabled: true });
      expect(groupOf(firstPerm.label)).toHaveAttribute('aria-disabled', 'true');
    });

    it('works without an onDenyChange handler', () => {
      render(<PermissionGrid value={0n} onChange={mockOnChange} mode="override" />);
      fireEvent.click(radio(firstPerm.label, 'Allow'));
      expect(mockOnChange).toHaveBeenCalledWith(firstBit);
    });

    describe('keyboard (WAI-ARIA radio group)', () => {
      it('puts only the checked option in the Tab order', () => {
        renderOverride({ value: firstBit });
        expect(radio(firstPerm.label, 'Allow')).toHaveAttribute('tabindex', '0');
        expect(radio(firstPerm.label, 'Inherit')).toHaveAttribute('tabindex', '-1');
        expect(radio(firstPerm.label, 'Deny')).toHaveAttribute('tabindex', '-1');
      });

      it('costs exactly one Tab stop per row', () => {
        renderOverride({ value: firstBit });
        const stops = screen
          .getAllByRole('radio')
          .filter((r) => r.getAttribute('tabindex') === '0');
        expect(stops).toHaveLength(rowCount);
      });

      it('ArrowRight selects and focuses the next option', () => {
        renderOverride();
        fireEvent.keyDown(radio(firstPerm.label, 'Inherit'), { key: 'ArrowRight' });
        expect(mockOnChange).toHaveBeenCalledWith(0n);
        expect(mockOnDenyChange).toHaveBeenCalledWith(firstBit);
        expect(radio(firstPerm.label, 'Deny')).toHaveFocus();
      });

      it('ArrowDown behaves like ArrowRight', () => {
        renderOverride();
        fireEvent.keyDown(radio(firstPerm.label, 'Inherit'), { key: 'ArrowDown' });
        expect(mockOnDenyChange).toHaveBeenCalledWith(firstBit);
      });

      it('ArrowLeft selects the previous option', () => {
        renderOverride();
        fireEvent.keyDown(radio(firstPerm.label, 'Inherit'), { key: 'ArrowLeft' });
        expect(mockOnChange).toHaveBeenCalledWith(firstBit);
        expect(radio(firstPerm.label, 'Allow')).toHaveFocus();
      });

      it('ArrowUp behaves like ArrowLeft', () => {
        renderOverride();
        fireEvent.keyDown(radio(firstPerm.label, 'Inherit'), { key: 'ArrowUp' });
        expect(mockOnChange).toHaveBeenCalledWith(firstBit);
      });

      it('ArrowRight on Deny wraps to Allow', () => {
        renderOverride({ deny: firstBit });
        fireEvent.keyDown(radio(firstPerm.label, 'Deny'), { key: 'ArrowRight' });
        expect(mockOnChange).toHaveBeenCalledWith(firstBit);
        expect(mockOnDenyChange).toHaveBeenCalledWith(0n);
      });

      it('ArrowLeft on Allow wraps to Deny', () => {
        renderOverride({ value: firstBit });
        fireEvent.keyDown(radio(firstPerm.label, 'Allow'), { key: 'ArrowLeft' });
        expect(mockOnDenyChange).toHaveBeenCalledWith(firstBit);
        expect(radio(firstPerm.label, 'Deny')).toHaveFocus();
      });

      it('Home selects the first option and End the last', () => {
        renderOverride();
        fireEvent.keyDown(radio(firstPerm.label, 'Inherit'), { key: 'Home' });
        expect(mockOnChange).toHaveBeenLastCalledWith(firstBit);
        fireEvent.keyDown(radio(firstPerm.label, 'Inherit'), { key: 'End' });
        expect(mockOnDenyChange).toHaveBeenLastCalledWith(firstBit);
        expect(radio(firstPerm.label, 'Deny')).toHaveFocus();
      });

      it('ignores other keys', () => {
        renderOverride();
        fireEvent.keyDown(radio(firstPerm.label, 'Inherit'), { key: 'a' });
        fireEvent.keyDown(radio(firstPerm.label, 'Inherit'), { key: 'Tab' });
        expect(mockOnChange).not.toHaveBeenCalled();
        expect(mockOnDenyChange).not.toHaveBeenCalled();
      });

      it('ignores arrow keys when disabled', () => {
        renderOverride({ disabled: true });
        fireEvent.keyDown(radio(firstPerm.label, 'Inherit'), { key: 'ArrowRight' });
        expect(mockOnChange).not.toHaveBeenCalled();
        expect(mockOnDenyChange).not.toHaveBeenCalled();
      });
    });

    describe('invalid rows', () => {
      it('marks the rows of invalidBits with aria-invalid and the invalid class', () => {
        const { container } = renderOverride({ invalidBits: firstBit });
        expect(groupOf(firstPerm.label)).toHaveAttribute('aria-invalid', 'true');
        expect(container.querySelectorAll('.permission-row.invalid')).toHaveLength(1);
        const other = PERMISSION_CATEGORIES[0].permissions[1];
        expect(groupOf(other.label)).not.toHaveAttribute('aria-invalid');
      });

      it('marks nothing by default', () => {
        const { container } = renderOverride();
        expect(container.querySelectorAll('.permission-row.invalid')).toHaveLength(0);
        expect(container.querySelectorAll('[aria-invalid]')).toHaveLength(0);
      });
    });

    describe('categories prop', () => {
      const custom: PermissionCategory[] = [
        {
          name: 'Custom group',
          note: 'A note about this group.',
          permissions: [
            { key: 'A', bit: 1n << 3n, label: 'Row A', description: 'Does A.' },
            { key: 'B', bit: 1n << 4n, label: 'Row B', description: 'Does B.', dangerous: true },
          ],
        },
      ];

      it('renders only the supplied groups and rows', () => {
        renderOverride({ categories: custom });
        expect(screen.getAllByRole('radiogroup')).toHaveLength(2);
        expect(screen.getByText('Custom group')).toBeInTheDocument();
        expect(screen.queryByText(PERMISSION_CATEGORIES[0].name)).not.toBeInTheDocument();
      });

      it('renders the group note under the header', () => {
        renderOverride({ categories: custom });
        expect(screen.getByText('A note about this group.')).toHaveClass(
          'permission-category-note'
        );
      });

      it('renders no note element for a group without one', () => {
        const { container } = renderOverride();
        expect(container.querySelector('.permission-category-note')).toBeNull();
      });

      it('points a dangerous row at its description and its MFA note', () => {
        renderOverride({ categories: custom });
        const ids = (groupOf('Row B').getAttribute('aria-describedby') as string).split(' ');
        expect(ids).toHaveLength(2);
        expect(document.getElementById(ids[0])).toHaveTextContent('Does B.');
        expect(document.getElementById(ids[1])).toHaveClass('permission-mfa-note');
        const plain = (groupOf('Row A').getAttribute('aria-describedby') as string).split(' ');
        expect(plain).toHaveLength(1);
      });
    });
  });

  describe('disabled styling', () => {
    it('adds disabled class to permission rows', () => {
      const { container } = render(<PermissionGrid value={0n} onChange={mockOnChange} disabled />);
      const disabledRows = container.querySelectorAll('.permission-row.disabled');
      expect(disabledRows.length).toBeGreaterThan(0);
    });
  });
});
