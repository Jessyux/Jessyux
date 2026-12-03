/* The Loafboard Worker (loaf.jessyux.com). Only /api/* reaches this code (assets.run_worker_first);
   everything else is the static board in dist-loafboard/ (built by build-loafboard.mjs).
     GET /api/unfurl?url=<link>  -> pin preview JSON (see loaf-unfurl.mjs)
     GET /api/img?u=<picture>    -> the picture, re-served so the board can copy it (TikTok and
                                    Instagram picture links expire, so pins keep their own copy)
   Optional secret META_TOKEN (a Meta app token) turns on Instagram's official oEmbed. */
import { unfurl, safeFetch, UnfurlError, IMG_MAX } from './loaf-unfurl.mjs';

const ORIGINS = /^https:\/\/((loaf\.)?jessyux\.com|[\w-]+\.claudeusercontent\.com|claude\.ai)$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const PER_MIN = 40;           // best-effort per-IP cap, per Worker isolate
const hits = new Map();

function cors(request){
  const o = request.headers.get('origin') || '';
  return ORIGINS.test(o) ? { 'access-control-allow-origin': o, vary: 'origin' } : {};
}
const json = (request, status, data, cache = 'no-store') => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache, 'x-content-type-options': 'nosniff', ...cors(request) },
});

function limited(request){
  const ip = request.headers.get('cf-connecting-ip') || 'local', now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.t > 60_000){ hits.set(ip, { t: now, n: 1 }); if (hits.size > 5000) hits.clear(); return false; }
  return ++h.n > PER_MIN;
}

async function cached(request, ctx, key, make){
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const k = new Request(key);
  if (cache){ const hit = await cache.match(k); if (hit){ const r = new Response(hit.body, hit); Object.entries(cors(request)).forEach(([a, b]) => r.headers.set(a, b)); return r; } }
  const res = await make();
  if (cache && res.ok && /max-age=[1-9]/.test(res.headers.get('cache-control') || '')){
    const copy = res.clone(); copy.headers.delete('access-control-allow-origin'); copy.headers.delete('vary');
    ctx?.waitUntil?.(cache.put(k, copy));
  }
  return res;
}

async function handleUnfurl(request, env, ctx){
  const raw = new URL(request.url).searchParams.get('url') || '';
  if (!raw || raw.length > 2048) return json(request, 400, { ok: false, error: 'bad_url' });
  const key = `https://loaf-cache.internal/unfurl?url=${encodeURIComponent(raw.trim())}`;
  return cached(request, ctx, key, async () => {
    if (limited(request)) return json(request, 429, { ok: false, error: 'rate_limited' });
    const r = await unfurl(raw, { env });
    // good results are kept 6 hours at the edge (TikTok picture links last about a day); misses 5 minutes
    return json(request, r.ok ? 200 : r.error === 'bad_url' || r.error === 'blocked' ? 400 : 200, r, r.ok ? 'public, max-age=21600' : 'public, max-age=300');
  });
}

async function handleImg(request, env, ctx){
  const u = new URL(request.url).searchParams.get('u') || '';
  if (!u || u.length > 4096) return new Response('Bad link', { status: 400, headers: cors(request) });
  return cached(request, ctx, `https://loaf-cache.internal/img?u=${encodeURIComponent(u)}`, async () => {
    if (limited(request)) return new Response('Slow down', { status: 429, headers: cors(request) });
    try {
      const r = await safeFetch(u, { accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8', maxBytes: IMG_MAX, truncate: false });
      // SVG can carry script, so only raster pictures are re-served from this origin
      if (!r.ok || !/^image\/(png|jpe?g|webp|gif|avif)/.test(r.type)) return new Response('Not a picture', { status: 415, headers: cors(request) });
      return new Response(r.bytes, { headers: {
        'content-type': r.type.split(';')[0], 'cache-control': 'public, max-age=86400',
        'content-security-policy': "default-src 'none'; sandbox", 'x-content-type-options': 'nosniff', ...cors(request) } });
    } catch (e){
      const code = e instanceof UnfurlError ? e.code : 'upstream';
      return new Response(code, { status: code === 'blocked' || code === 'bad_url' ? 400 : code === 'too_big' ? 413 : 502, headers: cors(request) });
    }
  });
}

export default {
  async fetch(request, env, ctx){
    const path = new URL(request.url).pathname;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors(request), 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400' } });
    if (request.method !== 'GET') return json(request, 405, { ok: false, error: 'method' });
    if (path === '/api/unfurl') return handleUnfurl(request, env, ctx);
    if (path === '/api/img') return handleImg(request, env, ctx);
    if (path.startsWith('/api/')) return json(request, 404, { ok: false, error: 'not_found' });
    return env.ASSETS.fetch(request);
  },
};
