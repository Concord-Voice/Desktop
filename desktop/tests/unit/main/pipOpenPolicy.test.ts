import { beforeEach, describe, expect, it } from 'vitest';
import {
  _pipOpenBudgetHeldForTesting,
  _resetPipOpenBudgetForTesting,
  consumePipOpenToken,
  isPipId,
  MAX_PIP_WINDOWS,
  MAX_PIP_WINDOWS_PER_CONNECTION,
  releasePipOpenBudget,
} from '@/main/pipOpenPolicy';
import type { ConnectionId } from '@/shared/connectionIdentity';

const A = 'connection-a' as ConnectionId;
const B = 'connection-b' as ConnectionId;

beforeEach(() => _resetPipOpenBudgetForTesting());

describe('PiP open admission', () => {
  it('limits new windows per rolling interval and releases tokens as they age', () => {
    for (let time = 0; time < 8; time++) expect(consumePipOpenToken(A, time)).toBe(true);
    expect(consumePipOpenToken(A, 8)).toBe(false);
    expect(consumePipOpenToken(A, 3_000)).toBe(true);
  });

  it('allows 8 opens in 3 seconds and refuses the 9th until the first one ages out', () => {
    for (let i = 0; i < 8; i++) expect(consumePipOpenToken(A, 1_000)).toBe(true);
    expect(consumePipOpenToken(A, 1_000)).toBe(false);
    expect(consumePipOpenToken(A, 3_999)).toBe(false);
    expect(consumePipOpenToken(A, 4_000)).toBe(true);
  });

  it('does not charge a refused open against the window', () => {
    for (let i = 0; i < 8; i++) consumePipOpenToken(A, 0);
    for (let i = 0; i < 8; i++) expect(consumePipOpenToken(A, 2_000)).toBe(false);
    for (let i = 0; i < 8; i++) expect(consumePipOpenToken(A, 3_000)).toBe(true);
  });

  // #86 RT5: one connection's opens never spend another's tokens.
  it('keeps one rolling window per connection', () => {
    for (let time = 0; time < 8; time++) expect(consumePipOpenToken(A, time)).toBe(true);
    expect(consumePipOpenToken(A, 8)).toBe(false);
    expect(consumePipOpenToken(B, 8)).toBe(true);
  });

  it("clears the released connection's history only", () => {
    for (let time = 0; time < 8; time++) {
      consumePipOpenToken(A, time);
      consumePipOpenToken(B, time);
    }
    releasePipOpenBudget(A);
    expect(_pipOpenBudgetHeldForTesting(A)).toBe(false);
    expect(_pipOpenBudgetHeldForTesting(B)).toBe(true);
    expect(consumePipOpenToken(A, 8)).toBe(true);
    expect(consumePipOpenToken(B, 8)).toBe(false);
  });

  it('caps one connection at half the process-wide ceiling', () => {
    expect(MAX_PIP_WINDOWS_PER_CONNECTION * 2).toBe(MAX_PIP_WINDOWS);
  });

  // #86 RT4: main keys PiPs `<connectionId>:<id>`, which is unambiguous only while an id
  // cannot contain ':'.
  it.each([
    'call',
    'screen-11111111-1111-4111-8111-111111111111',
    'a',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    'abcdefghijklmnopqrstuvwxyz',
    '0123456789_-',
    'x'.repeat(128),
  ])('accepts the PiP id %s', (id) => expect(isPipId(id)).toBe(true));

  it.each([
    '',
    'a:b',
    'connection-a:call',
    'x'.repeat(129),
    'a/b',
    'a b',
    ' ',
    'call\n',
    42,
    null,
    undefined,
    ['call'],
  ])('refuses the PiP id %j', (id) => expect(isPipId(id)).toBe(false));
});
