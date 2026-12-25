import { describe, it, expect, vi } from 'vitest';
import { sanitizeMedia, fetchInstagramMedia, handleInstagramFeed } from '../src/instagram/feed.js';

const env = {
  ENABLE_INSTAGRAM_FEED: 'true',
  INSTAGRAM_ACCOUNT_ID: '123456789',
  INSTAGRAM_GRAPH_API_VERSION: 'v27.0',
  INSTAGRAM_FEED_LIMIT: '6',
  INSTAGRAM_CACHE_TTL_SECONDS: '900',
  INSTAGRAM_ACCESS_TOKEN: 'mock-token-for-tests'
};

const request = new Request('https://example.com/api/instagram/feed');
const cors = { 'Access-Control-Allow-Origin': 'https://example.com' };
const image = { id: '1', media_type: 'IMAGE', media_url: 'https://cdn.example.com/image.jpg', permalink: 'https://www.instagram.com/p/example/', caption: 'Example caption' };

describe('Instagram feed', () => {
  it('IG01: returns disabled without contacting Meta', async () => {
    const fetcher = vi.fn();
    const response = await handleInstagramFeed(request, { ...env, ENABLE_INSTAGRAM_FEED: 'false' }, null, cors, null, fetcher);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'disabled', media: [] });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('IG02: accepts an empty Instagram account', async () => {
    const fetcher = vi.fn(async () => Response.json({ data: [] }));
    const response = await handleInstagramFeed(request, env, null, cors, null, fetcher);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok', media: [] });
  });

  it('IG03: sanitizes image posts', () => {
    const media = sanitizeMedia([{ ...image, private_field: 'excluded' }]);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject(image);
    expect(media[0]).not.toHaveProperty('private_field');
  });
});

describe('Instagram media validation', () => {
  it('IG04: retains video thumbnails', () => {
    const video = { ...image, media_type: 'VIDEO', media_url: 'https://cdn.example.com/video.mp4', thumbnail_url: 'https://cdn.example.com/thumbnail.jpg' };
    expect(sanitizeMedia([video])).toEqual([expect.objectContaining(video)]);
    expect(sanitizeMedia([{ ...video, thumbnail_url: null }])).toEqual([]);
  });

  it('IG05: retains carousel cover images', () => {
    const carousel = { ...image, media_type: 'CAROUSEL_ALBUM' };
    expect(sanitizeMedia([carousel])).toEqual([expect.objectContaining(carousel)]);
  });

  it('IG06: excludes unsupported or malformed media', () => {
    expect(sanitizeMedia([null, {}, { ...image, media_type: 'UNKNOWN' }, { ...image, id: 123 }])).toEqual([]);
  });

  it('IG07: rejects invalid or insecure URLs', () => {
    const invalid = ['http://example.com/image.jpg', 'javascript:alert(1)', 'not-a-url', 'https://user:password@example.com/image.jpg', null];
    for (const url of invalid) {
      expect(sanitizeMedia([{ ...image, media_url: url }])).toEqual([]);
      expect(sanitizeMedia([{ ...image, permalink: url }])).toEqual([]);
    }
  });

  it('IG08: limits the feed to six posts', () => {
    const posts = Array.from({ length: 10 }, (_, i) => ({ ...image, id: String(i + 1) }));
    const result = sanitizeMedia(posts);
    expect(result).toHaveLength(6);
    expect(result.map(item => item.id)).toEqual(posts.slice(0, 6).map(item => item.id));
    expect(sanitizeMedia(posts, 3)).toHaveLength(3);
  });
});

describe('Instagram upstream failure handling', () => {
  const unavailable = { status: 'unavailable', media: [] };

  it('IG09: rejects missing credentials without contacting Meta', async () => {
    const fetcher = vi.fn();
    const response = await handleInstagramFeed(request, { ...env, INSTAGRAM_ACCESS_TOKEN: undefined }, null, cors, null, fetcher);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(unavailable);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('IG10: sanitizes Meta authentication failures', async () => {
    const fetcher = vi.fn(async () => Response.json({ error: { code: 190, message: env.INSTAGRAM_ACCESS_TOKEN } }, { status: 401 }));
    const response = await handleInstagramFeed(request, env, null, cors, null, fetcher);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(unavailable);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('IG11: handles Meta rate limits', async () => {
    const fetcher = vi.fn(async () => Response.json({ error: { code: 4 } }, { status: 429 }));
    const response = await handleInstagramFeed(request, env, null, cors, null, fetcher);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(unavailable);
  });

  it('IG12: rejects invalid upstream responses', async () => {
    const responses = [Response.json({}), Response.json({ data: null }), Response.json({ data: {} }), new Response('invalid JSON')];
    for (const upstream of responses) {
      const fetcher = vi.fn(async () => upstream);
      const response = await handleInstagramFeed(request, env, null, cors, null, fetcher);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual(unavailable);
    }
  });

  it('IG13: handles upstream network failures', async () => {
    const fetcher = vi.fn(async () => { throw new Error('Simulated network failure'); });
    const response = await handleInstagramFeed(request, env, null, cors, null, fetcher);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(unavailable);
  });
});

describe('Instagram cache behavior', () => {
  const createCache = () => ({ match: vi.fn(async () => undefined), put: vi.fn(async () => undefined) });
  const createFetcher = () => vi.fn(async () => Response.json({ data: [image] }));

  it('IG14: retrieves and stores media on cache miss', async () => {
    const cache = createCache();
    const fetcher = createFetcher();
    const response = await handleInstagramFeed(request, env, null, cors, cache, fetcher);
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Instagram-Cache')).toBe('MISS');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.match).toHaveBeenCalledTimes(1);
    expect(cache.put).toHaveBeenCalledTimes(1);
    const [key, cached] = cache.put.mock.calls[0];
    expect(key.url).toBe(request.url);
    expect(await cached.json()).toMatchObject({ status: 'ok', media: [expect.objectContaining(image)] });
  });

  it('IG15: returns cached media without contacting Meta', async () => {
    const cache = createCache();
    const body = { status: 'ok', media: sanitizeMedia([image]), updatedAt: '2026-12-25T00:00:00.000Z' };
    cache.match.mockResolvedValue(Response.json(body));
    const fetcher = vi.fn();
    const response = await handleInstagramFeed(request, env, null, cors, cache, fetcher);
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Instagram-Cache')).toBe('HIT');
    expect(await response.json()).toEqual(body);
    expect(fetcher).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('IG16: falls back to Meta when cache retrieval fails', async () => {
    const cache = createCache();
    cache.match.mockRejectedValue(new Error('Cache read failure'));
    const fetcher = createFetcher();
    const response = await handleInstagramFeed(request, env, null, cors, cache, fetcher);
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.put).toHaveBeenCalledTimes(1);
  });

  it('IG17: preserves successful response when cache storage fails', async () => {
    const cache = createCache();
    cache.put.mockRejectedValue(new Error('Cache write failure'));
    const response = await handleInstagramFeed(request, env, null, cors, cache, createFetcher());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok', media: [expect.objectContaining(image)] });
  });

  it('IG18: applies valid cache TTL and falls back to 900 seconds', async () => {
    const cases = [['900', 900], ['300', 300], ['60', 60], ['3600', 3600], ['59', 900], ['3601', 900], ['invalid', 900], ['300.5', 900], [undefined, 900]];
    for (const [configured, expected] of cases) {
      const cache = createCache();
      const response = await handleInstagramFeed(request, { ...env, INSTAGRAM_CACHE_TTL_SECONDS: configured }, null, cors, cache, createFetcher());
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(cache.put.mock.calls[0][1].headers.get('Cache-Control')).toBe('public, max-age=' + expected);
    }
  });
});

describe('Instagram security and route integration', () => {
  it('IG19: protects access credentials', async () => {
    const fetcher = vi.fn(async () => Response.json({ data: [image], paging: { next: env.INSTAGRAM_ACCESS_TOKEN } }));
    const response = await handleInstagramFeed(request, env, null, cors, null, fetcher);
    expect(response.status).toBe(200);
    const [url, options] = fetcher.mock.calls[0];
    expect(new URL(url).origin).toBe('https://graph.facebook.com');
    expect(new URL(url).pathname).toBe('/v27.0/123456789/media');
    expect(new URL(url).searchParams.get('limit')).toBe('6');
    expect(url).not.toContain(env.INSTAGRAM_ACCESS_TOKEN);
    expect(options.headers.Authorization).toBe('Bearer ' + env.INSTAGRAM_ACCESS_TOKEN);
    expect(options.redirect).toBe('manual');
    expect(await response.text()).not.toContain(env.INSTAGRAM_ACCESS_TOKEN);
  });

  it('IG20: registers the Worker route and preserves CORS', async () => {
    const { default: worker } = await import('../src/index.js');
    const { env: workerEnv, createExecutionContext, waitOnExecutionContext } = await import('cloudflare:test');
    const ctx = createExecutionContext();
    const response = await worker.fetch(request, { ...workerEnv, ENABLE_INSTAGRAM_FEED: 'false' }, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(workerEnv.STOREFRONT_ORIGIN);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'disabled', media: [] });
  });

  it('IG21: never caches failed upstream responses', async () => {
    const cache = { match: vi.fn(async () => undefined), put: vi.fn(async () => undefined) };
    const fetcher = vi.fn(async () => Response.json({ error: { code: 190 } }, { status: 401 }));
    const response = await handleInstagramFeed(request, env, null, cors, cache, fetcher);
    expect(response.status).toBe(503);
    expect(cache.put).not.toHaveBeenCalled();
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('IG22: handles upstream timeout errors', async () => {
    const fetcher = vi.fn(async (url, options) => {
      expect(options.signal).toBeInstanceOf(AbortSignal);
      throw new DOMException('Simulated request timeout', 'TimeoutError');
    });
    const response = await handleInstagramFeed(request, env, null, cors, null, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'unavailable', media: [] });
  });
});

describe('Instagram upstream redirect security', () => { it('IG23: rejects upstream redirects without exposing credentials or caching', async () => { const cache = { match: vi.fn(async () => undefined), put: vi.fn(async () => undefined) }; const destination = 'https://redirect.example.com/collect'; const fetcher = vi.fn(async () => new Response(null, { status: 302, headers: { Location: destination } })); const response = await handleInstagramFeed(request, env, null, cors, cache, fetcher); expect(fetcher).toHaveBeenCalledTimes(1); const [url, options] = fetcher.mock.calls[0]; expect(new URL(url).origin).toBe('https://graph.facebook.com'); expect(options.redirect).toBe('manual'); expect(url).not.toContain(env.INSTAGRAM_ACCESS_TOKEN); expect(response.status).toBe(503); expect(response.headers.get('Cache-Control')).toBe('no-store'); expect(response.headers.get('Location')).toBeNull(); expect(cache.put).not.toHaveBeenCalled(); const body = await response.text(); expect(body).not.toContain(env.INSTAGRAM_ACCESS_TOKEN); expect(body).not.toContain(destination); expect(JSON.parse(body)).toEqual({ status: 'unavailable', media: [] }); }); });
