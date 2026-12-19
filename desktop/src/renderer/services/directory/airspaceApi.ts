import { z } from 'zod';
import { ServerTagSchema } from '../../types/ws-events';
import { apiFetchInContext, type ApiRequestContext } from '../system/requestContext';
import type { AirspaceSort } from './directoryValidation';

const PublicServerListingSchema = z.object({
  server_id: z.string(),
  name: z.string(),
  description: z.string(),
  icon_url: z.string().nullish(),
  banner_url: z.string().nullish(),
  primary_language: z.string(),
  tags: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  is_adults_only: z.boolean().default(false),
  is_nsfw: z.boolean().default(false),
  auto_nsfw: z.boolean().default(false),
  effective_nsfw: z.boolean().default(false),
  member_count: z.number().int().nonnegative(),
  invite_code: z.string(),
  server_tier: z.string().default('free'),
  server_tag: ServerTagSchema.nullish(),
  listed_at: z.string(),
});

const SearchAirspaceResponseSchema = z.object({
  servers: z.array(PublicServerListingSchema),
  next_cursor: z.string().nullable().optional(),
});

export type PublicServerListing = z.infer<typeof PublicServerListingSchema>;

export interface SearchAirspaceParams {
  q?: string;
  tags?: string[];
  language?: string;
  serverTag?: string;
  adultsOnly?: boolean | null;
  hasTag?: boolean | null;
  nsfw?: 'exclude' | 'include' | 'only';
  sort?: AirspaceSort;
  cursor?: string | null;
  limit?: number;
}

export interface SearchAirspaceResult {
  servers: PublicServerListing[];
  nextCursor: string | null;
}

export async function searchAirspaceDirectory(
  params: SearchAirspaceParams,
  context?: ApiRequestContext
): Promise<SearchAirspaceResult> {
  const qs = new URLSearchParams();
  if (params.q && params.q.trim()) qs.set('q', params.q.trim());
  if (params.tags && params.tags.length > 0) qs.set('tags', params.tags.join(','));
  if (params.language) qs.set('language', params.language);
  if (params.serverTag && params.serverTag.trim()) qs.set('server_tag', params.serverTag.trim());
  if (params.adultsOnly !== null && params.adultsOnly !== undefined) {
    qs.set('adults_only', String(params.adultsOnly));
  }
  if (params.hasTag !== null && params.hasTag !== undefined) {
    qs.set('has_tag', String(params.hasTag));
  }
  if (params.nsfw && params.nsfw !== 'exclude') {
    qs.set('nsfw', params.nsfw);
  }
  if (params.sort) qs.set('sort', params.sort);
  if (params.cursor) qs.set('cursor', params.cursor);
  if (params.limit) qs.set('limit', String(params.limit));

  const query = qs.toString();
  const path = query ? `/api/v1/directory/servers?${query}` : '/api/v1/directory/servers';
  const res = await apiFetchInContext(path, {}, context);
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg =
      body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error
        : 'Failed to search Airspace directory';
    throw new Error(msg);
  }

  const parsed = SearchAirspaceResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error('Unexpected Airspace directory response');
  }

  return {
    servers: parsed.data.servers,
    nextCursor: parsed.data.next_cursor ?? null,
  };
}
