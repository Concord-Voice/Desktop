import { describe, expect, it } from 'vitest';
import {
  DMMessageSchema,
  MemberJoinedSchema,
  MessageSchema,
  ProfileUpdatedSchema,
  ServerUpdatedSchema,
} from '@/renderer/types/ws-events';
import {
  ServerCapabilitiesSchema,
  isServerTagsUnsupported,
} from '@/renderer/stores/ui/clientConfigStore';

const sampleId = '11111111-1111-4111-8111-111111111111';
const sampleTs = '2026-12-13T20:00:00Z';
const sampleTag = { text: 'APEX', icon: 'shield', color: 'cobalt' };

describe('server_tag WS schemas and capability check', () => {
  it('accepts server_tag object, null, and omitted on profile_updated and server_updated', () => {
    for (const server_tag of [sampleTag, null, undefined]) {
      const prof = ProfileUpdatedSchema.safeParse({
        type: 'profile_updated',
        data: {
          user_id: sampleId,
          username: 'alice',
          ...(server_tag !== undefined ? { server_tag } : {}),
        },
      });
      expect(prof.success).toBe(true);

      const srv = ServerUpdatedSchema.safeParse({
        type: 'server_updated',
        data: {
          server_id: sampleId,
          name: 'Apex',
          ...(server_tag !== undefined ? { server_tag } : {}),
        },
      });
      expect(srv.success).toBe(true);
    }
    for (const badge_server_id of [sampleId, null, undefined]) {
      const prof = ProfileUpdatedSchema.safeParse({
        type: 'profile_updated',
        data: {
          user_id: sampleId,
          username: 'alice',
          server_tag: sampleTag,
          ...(badge_server_id !== undefined ? { badge_server_id } : {}),
        },
      });
      expect(prof.success).toBe(true);
    }

    expect(
      ProfileUpdatedSchema.safeParse({
        type: 'profile_updated',
        data: {
          user_id: sampleId,
          username: 'alice',
          badge_server_id: 'not-a-uuid',
        },
      }).success
    ).toBe(false);
  });

  it('accepts optional server_tag on message, dm_message, and member_joined', () => {
    expect(
      MessageSchema.safeParse({
        type: 'message',
        data: {
          id: sampleId,
          channel_id: sampleId,
          user_id: sampleId,
          username: 'alice',
          content: 'cipher',
          created_at: sampleTs,
          updated_at: sampleTs,
          server_tag: sampleTag,
        },
      }).success
    ).toBe(true);

    expect(
      DMMessageSchema.safeParse({
        type: 'dm_message',
        data: {
          conversation_id: sampleId,
          user_id: sampleId,
          server_tag: sampleTag,
        },
      }).success
    ).toBe(true);

    expect(
      MemberJoinedSchema.safeParse({
        type: 'member_joined',
        data: {
          server_id: sampleId,
          user_id: sampleId,
          server_tag: sampleTag,
        },
      }).success
    ).toBe(true);
  });

  it('parses serverTagsSupported capability and fails open while capabilities are null', () => {
    expect(isServerTagsUnsupported(null)).toBe(false);

    const supported = ServerCapabilitiesSchema.parse({
      auth: { oauthProviders: [] },
      features: { serverTagsSupported: true },
    });
    expect(isServerTagsUnsupported(supported)).toBe(false);

    const legacy = ServerCapabilitiesSchema.parse({
      auth: { oauthProviders: [] },
      features: {},
    });
    expect(isServerTagsUnsupported(legacy)).toBe(true);
  });
});
