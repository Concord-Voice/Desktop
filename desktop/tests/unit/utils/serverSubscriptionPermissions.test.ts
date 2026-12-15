import { describe, expect, it } from 'vitest';
import {
  ADMINISTRATOR,
  MANAGE_SUBSCRIPTION,
  canManageServerSubscriptionSetup,
} from '@/renderer/utils/policy/permissions';
import { ServerTierChangedSchema, ServerUpdatedSchema } from '@/renderer/types/ws-events';

describe('MANAGE_SUBSCRIPTION & server subscription setup', () => {
  it('pins MANAGE_SUBSCRIPTION to bit 36', () => {
    expect(MANAGE_SUBSCRIPTION).toBe(1n << 36n);
  });

  it('evaluates canManageServerSubscriptionSetup correctly', () => {
    expect(canManageServerSubscriptionSetup(true, false, 0n)).toBe(true);
    expect(canManageServerSubscriptionSetup(true, true, 0n)).toBe(true);
    expect(canManageServerSubscriptionSetup(false, false, MANAGE_SUBSCRIPTION)).toBe(false);
    expect(canManageServerSubscriptionSetup(false, false, ADMINISTRATOR)).toBe(false);
    expect(canManageServerSubscriptionSetup(false, true, 0n)).toBe(false);
    expect(canManageServerSubscriptionSetup(false, true, MANAGE_SUBSCRIPTION)).toBe(true);
    expect(canManageServerSubscriptionSetup(false, true, ADMINISTRATOR)).toBe(true);
  });

  it('validates server_tier_changed and extended server_updated WS schemas', () => {
    const tierChanged = ServerTierChangedSchema.safeParse({
      type: 'server_tier_changed',
      data: {
        server_id: '11111111-1111-4111-8111-111111111111',
        tier: 'mach2',
        previous_tier: 'groundspeed',
      },
    });
    expect(tierChanged.success).toBe(true);

    const serverUpdated = ServerUpdatedSchema.safeParse({
      type: 'server_updated',
      data: {
        server_id: '11111111-1111-4111-8111-111111111111',
        allow_role_subscription_management: true,
      },
    });
    expect(serverUpdated.success).toBe(true);
  });
});
