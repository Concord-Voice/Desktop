import { describe, expect, it } from 'vitest';
import {
  buildServerUpdateBody,
  hasUnsavedChanges,
  type ServerUpdateForm,
} from '@/renderer/services/system/serverUpdateApi';

const emptyImage = { removed: false, imageUrl: null };

describe('serverUpdateApi server_tag omit-unless-changed invariant', () => {
  const downgradedServer = {
    name: 'Old Name',
    icon_url: undefined,
    banner_url: undefined,
    allow_embedded_content: false,
    server_tag: null, // suppressed on read while downgraded, preserved in DB
  };

  it('omits server_tag when renaming a downgraded server without touching the tag editor', () => {
    const form: ServerUpdateForm = {
      name: 'Renamed Server',
      icon: emptyImage,
      banner: emptyImage,
      allowEmbeddedContent: false,
      serverTag: { dirty: false, value: null },
    };

    const body = buildServerUpdateBody(downgradedServer, form);
    expect(body).toEqual({ name: 'Renamed Server' });
    expect('server_tag' in body).toBe(false);
    expect(hasUnsavedChanges(downgradedServer, form)).toBe(true);
  });

  it('sends explicit server_tag: null when user clicks Remove Tag even on a downgraded server', () => {
    const form: ServerUpdateForm = {
      name: 'Old Name',
      icon: emptyImage,
      banner: emptyImage,
      allowEmbeddedContent: false,
      serverTag: { dirty: true, value: null },
    };

    const body = buildServerUpdateBody(downgradedServer, form);
    expect(body).toEqual({ name: 'Old Name', server_tag: null });
    expect(hasUnsavedChanges(downgradedServer, form)).toBe(true);
  });

  it('sends NFC-normalized server_tag when edited and omits when matching saved tag', () => {
    const entitledServer = {
      ...downgradedServer,
      server_tag: { text: 'APEX', icon: 'shield', color: 'cobalt' },
    };

    const unchanged: ServerUpdateForm = {
      name: 'Old Name',
      icon: emptyImage,
      banner: emptyImage,
      allowEmbeddedContent: false,
      serverTag: { dirty: true, value: { text: 'APEX', icon: 'shield', color: 'cobalt' } },
    };
    expect(buildServerUpdateBody(entitledServer, unchanged)).toEqual({ name: 'Old Name' });
    expect(hasUnsavedChanges(entitledServer, unchanged)).toBe(false);

    const edited: ServerUpdateForm = {
      ...unchanged,
      serverTag: { dirty: true, value: { text: 'e\u0301X', icon: 'star', color: 'sky' } },
    };
    expect(buildServerUpdateBody(entitledServer, edited)).toEqual({
      name: 'Old Name',
      server_tag: { text: '\u00e9X', icon: 'star', color: 'sky' },
    });
    expect(hasUnsavedChanges(entitledServer, edited)).toBe(true);
  });

  it('omits server_tag when an untagged server has only an empty-text icon/color draft', () => {
    const form: ServerUpdateForm = {
      name: 'Renamed Server',
      icon: emptyImage,
      banner: emptyImage,
      allowEmbeddedContent: false,
      serverTag: { dirty: true, value: { text: '', icon: 'crown', color: 'violet' } },
    };

    const body = buildServerUpdateBody(downgradedServer, form);
    expect(body).toEqual({ name: 'Renamed Server' });
    expect('server_tag' in body).toBe(false);
  });

  it('tracks allow_afterburner diffs in buildServerUpdateBody and hasUnsavedChanges', () => {
    const form: ServerUpdateForm = {
      name: 'Old Name',
      icon: emptyImage,
      banner: emptyImage,
      allowEmbeddedContent: false,
      allowAfterburner: true,
    };
    expect(buildServerUpdateBody(downgradedServer, form)).toEqual({
      name: 'Old Name',
      allow_afterburner: true,
    });
    expect(hasUnsavedChanges(downgradedServer, form)).toBe(true);
  });
});
