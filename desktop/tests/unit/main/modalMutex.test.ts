// @vitest-environment node
// #87 R13: main owns two native ceremony kinds (the self-hosted approval and the capture
// move), and at most one of them is open at a time, whichever kind it is.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetModalMutexForTesting,
  modalInFlight,
  onModalChange,
  tryAcquireModal,
} from '../../../src/main/modalMutex';

describe('cross-kind modal mutex (#87 R13)', () => {
  beforeEach(() => {
    _resetModalMutexForTesting();
  });

  it('starts free', () => {
    expect(modalInFlight()).toBeNull();
  });

  it('returns a release and reports the held kind', () => {
    const release = tryAcquireModal('capture');
    expect(typeof release).toBe('function');
    expect(modalInFlight()).toBe('capture');
  });

  it('refuses the OTHER kind while one is held', () => {
    tryAcquireModal('capture');
    expect(tryAcquireModal('self-hosted-approval')).toBeNull();
    expect(modalInFlight()).toBe('capture');
  });

  it('refuses the SAME kind while it is held', () => {
    tryAcquireModal('self-hosted-approval');
    expect(tryAcquireModal('self-hosted-approval')).toBeNull();
    expect(modalInFlight()).toBe('self-hosted-approval');
  });

  it('after release, the other kind acquires', () => {
    const release = tryAcquireModal('capture');
    release?.();
    expect(modalInFlight()).toBeNull();
    expect(tryAcquireModal('self-hosted-approval')).not.toBeNull();
    expect(modalInFlight()).toBe('self-hosted-approval');
  });

  it('releasing twice is a no-op and never frees a successor', () => {
    const first = tryAcquireModal('capture');
    first?.();
    const second = tryAcquireModal('self-hosted-approval');
    expect(second).not.toBeNull();
    first?.(); // stale release from the first holder
    expect(modalInFlight()).toBe('self-hosted-approval');
    expect(tryAcquireModal('capture')).toBeNull();
    second?.();
    second?.();
    expect(modalInFlight()).toBeNull();
  });

  it('_resetModalMutexForTesting frees a held slot', () => {
    tryAcquireModal('capture');
    _resetModalMutexForTesting();
    expect(modalInFlight()).toBeNull();
    expect(tryAcquireModal('capture')).not.toBeNull();
  });
});

describe('modal change subscription', () => {
  beforeEach(() => {
    _resetModalMutexForTesting();
  });

  it('tells a listener true on acquire and false on release, with the slot already updated', () => {
    const seen: Array<[boolean, string | null]> = [];
    onModalChange((inFlight) => seen.push([inFlight, modalInFlight()]));

    const release = tryAcquireModal('billing');
    expect(seen).toEqual([[true, 'billing']]);
    release?.();

    expect(seen).toEqual([
      [true, 'billing'],
      [false, null],
    ]);
  });

  it('tells nobody about a refused acquire', () => {
    tryAcquireModal('capture');
    const listener = vi.fn();
    onModalChange(listener);

    expect(tryAcquireModal('billing')).toBeNull();

    expect(listener).not.toHaveBeenCalled();
  });

  it('tells nobody about a second release, including one made while a successor holds', () => {
    const listener = vi.fn();
    onModalChange(listener);
    const first = tryAcquireModal('capture');
    first?.();
    listener.mockClear();

    first?.();
    expect(listener).not.toHaveBeenCalled();

    tryAcquireModal('security-key');
    listener.mockClear();
    first?.();
    expect(listener).not.toHaveBeenCalled();
    expect(modalInFlight()).toBe('security-key');
  });

  it('still acquires, releases and tells the others when a listener throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const other = vi.fn();
    onModalChange(() => {
      throw new Error('listener failed');
    });
    onModalChange(other);

    const release = tryAcquireModal('billing');
    expect(release).not.toBeNull();
    expect(modalInFlight()).toBe('billing');
    release?.();

    expect(modalInFlight()).toBeNull();
    expect(other.mock.calls).toEqual([[true], [false]]);
    expect(warn.mock.calls).toEqual([
      ['[modalMutex] a listener threw'],
      ['[modalMutex] a listener threw'],
    ]);
    warn.mockRestore();
  });

  it('stops telling a listener that unsubscribed, and only that one', () => {
    const gone = vi.fn();
    const staying = vi.fn();
    const unsubscribe = onModalChange(gone);
    onModalChange(staying);

    unsubscribe();
    tryAcquireModal('capture')?.();

    expect(gone).not.toHaveBeenCalled();
    expect(staying).toHaveBeenCalledTimes(2);
  });

  it('_resetModalMutexForTesting drops listeners', () => {
    const listener = vi.fn();
    onModalChange(listener);

    _resetModalMutexForTesting();
    tryAcquireModal('capture')?.();

    expect(listener).not.toHaveBeenCalled();
  });
});
