const FIELDS = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp';
const TYPES = new Set(['IMAGE', 'VIDEO', 'CAROUSEL_ALBUM']);

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function sanitizeMedia(items, limit = 6) {
  return items.filter(item => item && typeof item.id === 'string' && TYPES.has(item.media_type)).map(item => ({
    id: item.id,
    caption: typeof item.caption === 'string' ? item.caption.slice(0, 2200) : '',
    media_type: item.media_type,
    media_url: httpsUrl(item.media_url),
    thumbnail_url: httpsUrl(item.thumbnail_url),
    permalink: httpsUrl(item.permalink),
    timestamp: typeof item.timestamp === 'string' ? item.timestamp : null
  })).filter(item => item.permalink && (item.media_type === 'VIDEO' ? item.thumbnail_url : item.media_url)).slice(0, limit);
}

export async function fetchInstagramMedia(env, fetcher = (...args) => globalThis.fetch(...args)) {
  const accountId = String(env.INSTAGRAM_ACCOUNT_ID || '');
  const version = String(env.INSTAGRAM_GRAPH_API_VERSION || '');
  const token = env.INSTAGRAM_ACCESS_TOKEN;
  const limit = Number(env.INSTAGRAM_FEED_LIMIT || 6);
  if (!/^[0-9]+$/.test(accountId) || !/^v[0-9]+[.][0-9]+$/.test(version) || typeof token !== 'string' || !token.trim() || !Number.isInteger(limit) || limit < 1 || limit > 6) throw new Error('Instagram configuration unavailable');
  const url = new URL('https://graph.facebook.com/' + version + '/' + accountId + '/media');
  url.searchParams.set('fields', FIELDS);
  url.searchParams.set('limit', String(limit));
  const response = await fetcher(url.toString(), {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'manual',
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) { console.warn('INSTAGRAM UPSTREAM HTTP STATUS', response.status); throw new Error('Instagram upstream request failed'); }
  const body = await response.json();
  if (!Array.isArray(body?.data)) throw new Error('Instagram response invalid');
  return sanitizeMedia(body.data, limit);
}

export async function handleInstagramFeed(request, env, ctx, corsHeaders, cache = globalThis.caches?.default, fetcher = (...args) => globalThis.fetch(...args)) {
  const headers = { ...corsHeaders, 'Cache-Control': 'no-store' };
  if (env.ENABLE_INSTAGRAM_FEED !== 'true') {
    return Response.json({ status: 'disabled', media: [] }, { status: 200, headers });
  }
  const configuredTtl = Number(env.INSTAGRAM_CACHE_TTL_SECONDS || 900);
  const ttl = Number.isInteger(configuredTtl) && configuredTtl >= 60 && configuredTtl <= 3600 ? configuredTtl : 900;
  const cacheKey = new Request(new URL('/api/instagram/feed', request.url).href, { method: 'GET' });
  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const body = await cached.json();
        if (body.status === 'ok' && Array.isArray(body.media)) {
          return Response.json(body, { status: 200, headers: { ...headers, 'X-Instagram-Cache': 'HIT' } });
        }
      }
    } catch { console.warn('INSTAGRAM CACHE READ FAILED'); }
  }
  try {
    const media = await fetchInstagramMedia(env, fetcher);
    const body = { status: 'ok', media, updatedAt: new Date().toISOString() };
    if (cache) {
      try {
        const cachedResponse = Response.json(body, { headers: { 'Cache-Control': 'public, max-age=' + ttl } });
        const task = cache.put(cacheKey, cachedResponse).catch(() => console.warn('INSTAGRAM CACHE WRITE FAILED'));
        if (ctx?.waitUntil) ctx.waitUntil(task);
        else await task;
      } catch { console.warn('INSTAGRAM CACHE WRITE FAILED'); }
    }
    return Response.json(body, { status: 200, headers: { ...headers, 'X-Instagram-Cache': 'MISS' } });
  } catch (error) {
    console.warn('INSTAGRAM FEED UNAVAILABLE', { category: ['Instagram configuration unavailable', 'Instagram upstream request failed', 'Instagram response invalid'].includes(error?.message) ? error.message : ['TimeoutError', 'AbortError', 'TypeError', 'SyntaxError'].includes(error?.name) ? error.name : 'UnknownError' });
    return Response.json({ status: 'unavailable', media: [] }, { status: 503, headers });
  }
}
