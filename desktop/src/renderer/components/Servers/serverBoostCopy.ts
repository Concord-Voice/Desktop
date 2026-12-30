import type { Server } from '../../types/server';
import type {
  AfterburnerPoolState,
  ServerBoostPlan,
  ServerPlansResponse,
} from '../../services/system/serverBillingApi';

export const SERVER_TIER_LABELS: Record<string, string> = {
  groundspeed: 'Groundspeed (Free)',
  mach1: 'Mach 1',
  mach2: 'Mach 2',
  mach3: 'Mach 3',
  selfhost: 'Self-Hosted',
};

export const TIER_HIGHLIGHTS: Record<ServerBoostPlan, readonly string[]> = {
  mach1: [
    '1080p60 video floor & studio audio',
    '256 MiB file uploads',
    'Animated server icon & banner',
  ],
  mach2: [
    '1440p60 video floor & studio audio',
    '512 MiB file uploads',
    'Server Tag, Custom Invite Link & animated icon/banner',
  ],
  mach3: [
    '4K60 video floor & studio audio',
    '1 GiB file uploads',
    'Server Tag, Custom Invite Link & animated icon/banner',
  ],
};

export const POOL_STATE_SHORT_LABELS: Record<AfterburnerPoolState, string> = {
  pledging: 'Pledging',
  activating: 'Activating',
  active: 'Active',
  dissolving: 'Dissolving',
  dissolved: 'Dissolved',
  canceled: 'Canceled',
};

export const OPEN_AFTERBURNER_POOL_STATES = new Set<string>([
  'pledging',
  'activating',
  'active',
  'dissolving',
]);

export function serverTierLabel(tier: string): string {
  return Object.hasOwn(SERVER_TIER_LABELS, tier) ? SERVER_TIER_LABELS[tier] : tier;
}

export function formatPriceCents(cents: number, currency = 'usd'): string {
  const code = currency.toUpperCase();
  if (code === 'USD') {
    return `$${(cents / 100).toFixed(2)}`;
  }
  return `${code} ${(cents / 100).toFixed(2)}`;
}

export function formatUploadCap(bytes: number): string {
  if (bytes < 0) return 'Unlimited';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${Math.round(bytes / (1024 * 1024 * 1024))} GiB`;
  }
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}

/** A slot count for the tier card, such as "250 emoji slots". */
export function formatSlots(count: number, noun: string): string {
  return `${count < 0 ? 'Unlimited' : count} ${noun}`;
}

export function checkServerYearSavesMonth(plans: ServerPlansResponse | null | undefined): boolean {
  if (!plans || plans.plans.length === 0) return false;
  const planIds = Array.from(new Set(plans.plans.map((p) => p.plan)));
  if (planIds.length === 0) return false;
  return planIds.every((plan) => {
    const month = plans.plans.find((p) => p.plan === plan && p.interval === 'month');
    const year = plans.plans.find((p) => p.plan === plan && p.interval === 'year');
    return month !== undefined && year !== undefined && year.unit_amount === month.unit_amount * 11;
  });
}

export function isBoostBarVisible(
  server: Pick<Server, 'server_tier' | 'afterburner_pool_state'> | null | undefined
): boolean {
  if (!server) return false;
  if (server.server_tier === 'selfhost') return false;
  if (
    server.server_tier === 'mach1' ||
    server.server_tier === 'mach2' ||
    server.server_tier === 'mach3'
  ) {
    return true;
  }
  return Boolean(
    server.afterburner_pool_state && OPEN_AFTERBURNER_POOL_STATES.has(server.afterburner_pool_state)
  );
}
