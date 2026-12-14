import { describe, it, expect } from 'vitest';
import {
  cleanInstagramMetadata,
  matchMediaProvider,
  parseItunesLookupPayload,
  parseOembedPayload,
} from '../../../src/main/linkPreviewProviders';

describe('main/linkPreviewProviders', () => {
  it('matches YouTube, Spotify, Apple Music, TikTok, and Instagram URLs', () => {
    const yt = matchMediaProvider(new URL('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
    expect(yt?.provider).toBe('youtube');
    expect(yt?.mediaType).toBe('video');
    expect(yt?.aspectRatio).toBe('16:9');
    expect(yt?.oembedUrl).toContain('youtube.com/oembed');

    const ytShort = matchMediaProvider(new URL('https://youtube.com/shorts/dQw4w9WgXcQ'));
    expect(ytShort?.mediaType).toBe('short');
    expect(ytShort?.aspectRatio).toBe('9:16');

    const sp = matchMediaProvider(new URL('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC'));
    expect(sp?.provider).toBe('spotify');
    expect(sp?.mediaType).toBe('track');
    expect(sp?.prefersHtmlAudio).toBe(true);

    const am = matchMediaProvider(
      new URL('https://music.apple.com/us/album/midnights/1649434004?i=1649434009')
    );
    expect(am?.provider).toBe('apple_music');
    expect(am?.mediaType).toBe('track');
    expect(am?.itunesLookupUrl).toBe('https://itunes.apple.com/lookup?id=1649434009&country=us');

    const tt = matchMediaProvider(new URL('https://www.tiktok.com/@creator/video/712345678901234'));
    expect(tt?.provider).toBe('tiktok');
    expect(tt?.aspectRatio).toBe('9:16');
    expect(tt?.oembedUrl).toContain('tiktok.com/oembed');

    const ig = matchMediaProvider(new URL('https://www.instagram.com/reel/CxYz12345/'));
    expect(ig?.provider).toBe('instagram');
    expect(ig?.mediaType).toBe('reel');
    expect(ig?.aspectRatio).toBe('9:16');

    expect(matchMediaProvider(new URL('https://example.com/article'))).toBeNull();
  });

  it('parses oEmbed and iTunes Lookup payloads safely with https-only URLs', () => {
    expect(
      parseOembedPayload(
        {
          title: 'Great Talk',
          author_name: 'Channel',
          provider_name: 'YouTube',
          thumbnail_url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
        },
        'YouTube'
      )
    ).toEqual({
      title: 'Great Talk',
      authorName: 'Channel',
      collectionName: null,
      siteName: 'YouTube',
      durationSeconds: null,
      thumbnailUrl: 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
      audioPreviewUrl: null,
    });

    const apple = parseItunesLookupPayload(
      {
        results: [
          {
            trackId: 1649434009,
            trackName: 'Anti-Hero',
            artistName: 'Taylor Swift',
            collectionName: 'Midnights',
            trackTimeMillis: 200_690,
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Music/100x100bb.jpg',
            previewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/preview.m4a',
          },
        ],
      },
      '1649434009'
    );
    expect(apple).toEqual({
      title: 'Anti-Hero',
      authorName: 'Taylor Swift',
      collectionName: 'Midnights',
      siteName: 'Apple Music',
      durationSeconds: 201,
      thumbnailUrl: 'https://is1-ssl.mzstatic.com/image/thumb/Music/600x600bb.jpg',
      audioPreviewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/preview.m4a',
    });
  });

  it('cleans Instagram login-wall boilerplate and extracts @author + caption', () => {
    expect(
      cleanInstagramMetadata(
        {
          title: 'Log in • Instagram',
          description: null,
          siteName: 'Instagram',
          imageUrl: null,
          audioUrl: null,
          durationSeconds: null,
        },
        'reel'
      )
    ).toEqual({
      title: 'Instagram Reel',
      description: null,
      authorName: null,
    });

    expect(
      cleanInstagramMetadata(
        {
          title: 'Ada (@ada_dev) on Instagram: "Shipping end-to-end encrypted embeds"',
          description: 'Likes, comments',
          siteName: 'Instagram',
          imageUrl: 'https://scontent.cdninstagram.com/v/p.jpg',
          audioUrl: null,
          durationSeconds: null,
        },
        'post'
      )
    ).toEqual({
      title: 'Shipping end-to-end encrypted embeds',
      description: 'Likes, comments',
      authorName: '@ada_dev',
    });
  });
});
