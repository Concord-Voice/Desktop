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
  nsfw?: 'exclude' | 'include';
  sort?: AirspaceSort;
  cursor?: string | null;
  limit?: number;
}

export interface SearchAirspaceResult {
  servers: PublicServerListing[];
  nextCursor: string | null;
}

function buildSearchQuery(params: SearchAirspaceParams): string {
  const qs = new URLSearchParams();
  const trimmedQuery = params.q?.trim();
  if (trimmedQuery) qs.set('q', trimmedQuery);
  if (params.tags?.length) qs.set('tags', params.tags.join(','));
  if (params.language) qs.set('language', params.language);
  const trimmedServerTag = params.serverTag?.trim();
  if (trimmedServerTag) qs.set('server_tag', trimmedServerTag);
  if (params.nsfw && params.nsfw !== 'exclude') {
    qs.set('nsfw', params.nsfw);
  }
  if (params.sort) qs.set('sort', params.sort);
  if (params.cursor) qs.set('cursor', params.cursor);
  if (params.limit) qs.set('limit', String(params.limit));
  return qs.toString();
}

function extractErrorMessage(body: unknown): string {
  if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
    return body.error;
  }
  return 'Failed to search Airspace directory';
}

export async function searchAirspaceDirectory(
  params: SearchAirspaceParams,
  context?: ApiRequestContext
): Promise<SearchAirspaceResult> {
  const query = buildSearchQuery(params);
  const res = await apiFetchInContext(
    '/api/v1/directory/servers',
    {},
    context,
    query ? new URLSearchParams(query) : undefined
  );
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(extractErrorMessage(body));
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
