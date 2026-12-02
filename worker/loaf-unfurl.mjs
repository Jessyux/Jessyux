// Loafboard link import: turns a pasted link into a pin preview.
//   unfurl(url, { fetch, env }) -> { ok:true, url, source, title, author, thumb, images[], steps[], embed, ... }
//                               or { ok:false, error, url, source }
// YouTube and TikTok use their public oEmbed endpoints, Pinterest tries oEmbed then the page's
// OpenGraph tags, Instagram uses Meta's oEmbed when META_TOKEN is set and the page's tags otherwise,
// and any other site is read from its OpenGraph/meta tags plus schema.org Recipe/HowTo steps.
// Every outbound request goes through safeFetch: https only, no IP literals or internal hostnames,
// each redirect re-checked, a byte cap and one deadline for the whole chain.
// Pure helpers are exported so tests/loaf-unfurl.test.mjs can check them without a network.

export const UA = 'Mozilla/5.0 (compatible; Loafboard/1.0; +https://loaf.jessyux.com)';
const HTML_MAX = 1_500_000, YT_PAGE_MAX = 3_000_000, JSON_MAX = 200_000;
export const IMG_MAX = 6_000_000;
const DEADLINE_MS = 9000, MAX_HOPS = 5, MAX_IMAGES = 16, MAX_STEPS = 30;

export class UnfurlError extends Error {
  constructor(code, detail){ super(detail || code); this.code = code; }
}

/* ---------- URL safety ---------- */
const BAD_HOST = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa|in-addr\.arpa|ip6\.arpa)$/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

// Returns a URL object for a safe https URL, or throws UnfurlError('bad_url' | 'blocked').
// http is upgraded to https (most sites redirect anyway and we never fetch plain http).
export function safeUrl(input){
  let u;
  try { u = new URL(String(input).trim()); } catch { throw new UnfurlError('bad_url'); }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:') throw new UnfurlError('bad_url', 'Only web links');
  if (u.username || u.password) throw new UnfurlError('blocked', 'Credentials in URL');
  if (u.port && u.port !== '443') throw new UnfurlError('blocked', 'Unusual port');
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  // IP literals (v4 after WHATWG normalisation, so 0x7f.1 and 2130706433 land here too) and any v6 literal
  if (!h || IPV4.test(h) || h.startsWith('[') || h.includes(':')) throw new UnfurlError('blocked', 'IP address');
  if (!h.includes('.') || BAD_HOST.test(h)) throw new UnfurlError('blocked', 'Internal host');
  u.hash = '';
  return u;
}

// Pulls the first http(s) link out of shared text ("Look at this https://...").
export function findUrl(text){
  const s = String(text || '').trim();
  const m = s.match(/https?:\/\/[^\s<>"']+/i);
  if (m) return m[0].replace(/[),.;!?]+$/, '');
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s)) return 'https://' + s;
  return '';
}

const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igsh|igshid|si|feature|ref_src|_r|_t|is_from_webapp|sender_device|share_\w+)$/i;
export function stripTracking(u){
  const x = new URL(u);
  [...x.searchParams.keys()].forEach(k => { if (TRACKING.test(k)) x.searchParams.delete(k); });
  return x.toString();
}

/* ---------- source detection ---------- */
export function sourceOf(u){
  const h = new URL(u).hostname.replace(/^(www|m|mobile|music)\./, '');
  if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(h)) return 'YouTube';
  if (/(^|\.)tiktok\.com$/.test(h)) return 'TikTok';
  if (/(^|\.)(instagram\.com|instagr\.am)$/.test(h)) return 'Instagram';
  if (/(^|\.)pinterest\.[a-z.]+$/.test(h) || h === 'pin.it') return 'Pinterest';
  return 'Website';
}

export function youtubeId(u){
  const x = new URL(u), h = x.hostname.replace(/^(www|m|music)\./, '');
  let id = '';
  if (h === 'youtu.be') id = x.pathname.split('/')[1];
  else if (x.searchParams.get('v')) id = x.searchParams.get('v');
  else { const m = x.pathname.match(/^\/(shorts|embed|live|v)\/([\w-]{11})/); if (m) id = m[2]; }
  return /^[\w-]{11}$/.test(id || '') ? id : '';
}
// "90", "90s", "1m30s", "1h2m3s" -> seconds
export function parseStart(v){
  if (!v) return null;
  if (/^\d+s?$/.test(v)) return parseInt(v, 10);
  const m = String(v).match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!m || !m[0]) return null;
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
}
export function instagramCode(u){
  const m = new URL(u).pathname.match(/^\/(?:[\w.]+\/)?(p|reel|reels|tv)\/([\w-]{5,})/);
  return m ? { kind: m[1] === 'p' ? 'p' : m[1] === 'tv' ? 'tv' : 'reel', code: m[2] } : null;
}
export function pinterestId(u){
  const m = new URL(u).pathname.match(/\/pin\/(?:[\w-]*?-{1,2})?(\d{6,})/);
  return m ? m[1] : '';
}
export function tiktokId(u){
  const m = new URL(u).pathname.match(/\/(video|photo)\/(\d{8,})/);
  return m ? m[2] : '';
}

/* ---------- HTML parsing (regex based: runs the same in Workers and Node tests) ---------- */
const ENT = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ', ndash:'–', mdash:'—', hellip:'…', rsquo:'’', lsquo:'‘', rdquo:'”', ldquo:'“', middot:'·', bull:'•', copy:'©', reg:'®', trade:'™', deg:'°', frac12:'½', frac14:'¼', frac34:'¾', times:'×' };
export function decodeEntities(s){
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => {
    if (e[0] === '#'){ const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return m; } }
    return ENT[e.toLowerCase()] ?? m;
  });
}
const clean = (s, max = 300) => {
  const t = decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : t;
};
function attrs(tag){
  const o = {}, re = /([^\s=/>"']+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
  let m; tag = tag.replace(/^<\s*[\w-]+/, '');
  while ((m = re.exec(tag))) o[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  return o;
}
const tags = (html, name) => (html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) || []).map(attrs);
function absUrl(v, base){
  if (!v) return '';
  try { const u = new URL(v.trim(), base); if (u.protocol === 'http:') u.protocol = 'https:'; return u.protocol === 'https:' ? u.toString() : ''; } catch { return ''; }
}

export function parseMeta(html, base){
  const head = html.slice(0, 600_000), meta = {};
  tags(head, 'meta').forEach(a => {
    const k = (a.property || a.name || a.itemprop || '').toLowerCase();
    if (k && a.content != null && !(k in meta)) meta[k] = a.content;
  });
  const links = tags(head, 'link');
  const t = head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const icon = links.find(l => /(^|\s)(apple-touch-icon|icon)(\s|$)/i.test(l.rel || ''));
  const imgSrc = links.find(l => /(^|\s)image_src(\s|$)/i.test(l.rel || ''));
  const canon = links.find(l => /(^|\s)canonical(\s|$)/i.test(l.rel || ''));
  const authorMeta = meta.author || meta['article:author'] || meta['twitter:creator'] || '';
  return {
    title: clean(meta['og:title'] || meta['twitter:title'] || (t && t[1]) || '', 160),
    description: clean(meta['og:description'] || meta['twitter:description'] || meta.description || '', 300),
    site: clean(meta['og:site_name'] || meta['application-name'] || '', 60),
    author: /^https?:/i.test(authorMeta) ? '' : clean(authorMeta, 80),
    image: absUrl(meta['og:image:secure_url'] || meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || meta['twitter:image:src'] || (imgSrc && imgSrc.href) || '', base),
    imageW: +meta['og:image:width'] || 0, imageH: +meta['og:image:height'] || 0,
    video: absUrl(meta['og:video:secure_url'] || meta['og:video:url'] || meta['og:video'] || '', base),
    type: (meta['og:type'] || '').toLowerCase(),
    icon: absUrl(icon && icon.href, base),
    canonical: absUrl((canon && canon.href) || meta['og:url'] || '', base),
  };
}

const SKIP_IMG = /(logo|icon|avatar|sprite|pixel|spacer|badge|emoji|spinner|loader|placeholder|blank|tracking|gravatar|ads?[/_-]|banner-ad|1x1|share-?button)/i;
export function pageImages(html, base, extra = []){
  const out = [], seen = new Set();
  const add = (src, caption) => {
    const u = absUrl(src, base); if (!u || /\.svg(\?|$)/i.test(u) || u.startsWith('data:')) return;
    const key = u.replace(/[?#].*$/, '').replace(/-\d+x\d+(?=\.\w+$)/, '');
    if (seen.has(key)) return; seen.add(key); out.push({ src: u, caption: clean(caption || '', 80) });
  };
  extra.forEach(e => e && add(e.src || e, e.caption));
  const body = html.slice(0, HTML_MAX);
  tags(body, 'img').forEach(a => {
    if (out.length >= MAX_IMAGES) return;
    const w = parseInt(a.width, 10), h = parseInt(a.height, 10);
    if ((w && w < 160) || (h && h < 120)) return;
    let src = a['data-src'] || a['data-lazy-src'] || a['data-original'] || a.src || '';
    const set = a.srcset || a['data-srcset'] || a['data-lazy-srcset'];
    if (set){ const best = set.split(',').map(s => s.trim().split(/\s+/)).map(([u, d]) => [u, parseFloat(d) || 1]).sort((x, y) => y[1] - x[1])[0]; if (best && best[0]) src = best[0]; }
    if (!src || SKIP_IMG.test(src) || SKIP_IMG.test(a.class || '') || SKIP_IMG.test(a.alt || '') && !a.alt?.includes(' ')) return;
    add(src, a.alt || a.title);
  });
  return out.slice(0, MAX_IMAGES);
}

/* schema.org JSON-LD: Recipe.recipeInstructions or HowTo.step -> steps */
export function jsonLdNodes(html){
  const out = [], re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))){
    let j; try { j = JSON.parse(m[1].trim().replace(/^<!--|-->$/g, '')); } catch { continue; }
    const walk = n => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!n || typeof n !== 'object') return;
      out.push(n);
      if (n['@graph']) walk(n['@graph']);
      if (n.mainEntity) walk(n.mainEntity);
    };
    walk(j);
  }
  return out;
}
const isType = (n, t) => [].concat(n['@type'] || []).some(x => String(x).toLowerCase() === t);
const ldImage = v => { if (!v) return ''; if (Array.isArray(v)) return ldImage(v[0]); if (typeof v === 'object') return v.url || v.contentUrl || ''; return String(v); };
const ldName = v => { if (!v) return ''; if (Array.isArray(v)) return ldName(v[0]); if (typeof v === 'object') return v.name || ''; return String(v); };

export function stepsFromJsonLd(nodes, base){
  const host = nodes.find(n => isType(n, 'recipe') && n.recipeInstructions) || nodes.find(n => isType(n, 'howto') && (n.step || n.steps));
  if (!host) return null;
  const steps = [];
  const take = (s, section) => {
    if (!s || steps.length >= MAX_STEPS) return;
    if (typeof s === 'string'){ s.split(/\n+/).map(x => clean(x, 500)).filter(Boolean).forEach(text => steps.push({ text, image: '', href: '' })); return; }
    if (Array.isArray(s)) return s.forEach(x => take(x, section));
    if (isType(s, 'howtosection') || s.itemListElement) return take(s.itemListElement, s.name);
    const text = clean(s.text || s.description || s.name || '', 500);
    if (text) steps.push({ text, image: absUrl(ldImage(s.image), base), href: absUrl(s.url, base) });
  };
  take(host.recipeInstructions || host.step || host.steps);
  return {
    title: clean(host.name || host.headline || '', 160),
    author: clean(ldName(host.author), 80),
    image: absUrl(ldImage(host.image), base),
    steps: steps.slice(0, MAX_STEPS),
  };
}

/* "0:00 Intro / 1:05 Mix the dough" chapter lines from a video description */
export function chaptersFromText(text){
  const out = [];
  String(text || '').split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*(?:[-•*▶►]\s*)?\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s*(?:[-–—:|.)]\s*)?(.{2,140})$/);
    if (!m) return;
    const t = m[1].split(':').reduce((a, b) => a * 60 + +b, 0), text = clean(m[2], 140);
    if (text && !out.some(c => c.t === t)) out.push({ t, text });
  });
  out.sort((a, b) => a.t - b.t);
  return out.length >= 2 ? out.slice(0, MAX_STEPS) : [];
}
/* "1. Mix flour" or "Step 2: Fold" lines from a caption or description */
export function numberedSteps(text){
  const out = [];
  String(text || '').split(/\r?\n|(?=\s(?:step\s*)?\d{1,2}[.)]\s)/i).forEach(line => {
    const m = line.match(/^\s*(?:step\s*)?(\d{1,2})\s*[.):-]\s+(.{3,300})$/i);
    if (m && +m[1] === out.length + 1) out.push({ text: clean(m[2], 300) });
  });
  return out.length >= 2 ? out.slice(0, MAX_STEPS) : [];
}

/* YouTube's watch page carries the full description and length in a JSON blob */
export function youtubePageData(html){
  const pick = key => { const m = html.match(new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`)); if (!m) return ''; try { return JSON.parse(`"${m[1]}"`); } catch { return ''; } };
  return { description: pick('shortDescription'), length: parseInt(pick('lengthSeconds'), 10) || null };
}

/* ---------- fetching ---------- */
// fetch with SSRF checks on every hop, one deadline for the chain and a byte cap.
// truncate:true keeps the first maxBytes of a long page instead of failing.
export async function safeFetch(input, { fetch: f = fetch, accept = 'text/html,application/xhtml+xml', maxBytes = HTML_MAX, truncate = true, deadline = Date.now() + DEADLINE_MS, headers = {} } = {}){
  let u = safeUrl(input);
  for (let hop = 0; hop <= MAX_HOPS; hop++){
    const left = deadline - Date.now(); if (left <= 0) throw new UnfurlError('timeout');
    let r;
    try {
      r = await f(u.toString(), { redirect: 'manual', headers: { 'user-agent': UA, accept, 'accept-language': 'en;q=0.9', ...headers }, signal: AbortSignal.timeout(left) });
    } catch (e){
      throw new UnfurlError(e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'upstream', String(e && e.message || e));
    }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')){
      try { r.body?.cancel?.(); } catch {}
      u = safeUrl(new URL(r.headers.get('location'), u).toString());
      continue;
    }
    const len = +r.headers.get('content-length') || 0;
    if (len > maxBytes && !truncate){ try { r.body?.cancel?.(); } catch {} throw new UnfurlError('too_big'); }
    const bytes = await readCapped(r, maxBytes, truncate);
    return { status: r.status, ok: r.ok, url: u.toString(), type: (r.headers.get('content-type') || '').toLowerCase(), bytes, text: () => new TextDecoder().decode(bytes) };
  }
  throw new UnfurlError('upstream', 'Too many redirects');
}
async function readCapped(r, max, truncate){
  if (!r.body){ const b = new Uint8Array(await r.arrayBuffer()); if (b.length > max && !truncate) throw new UnfurlError('too_big'); return b.slice(0, max); }
  const reader = r.body.getReader(), parts = []; let n = 0;
  for (;;){
    const { done, value } = await reader.read(); if (done) break;
    n += value.length; parts.push(value);
    if (n > max){ try { await reader.cancel(); } catch {} if (!truncate) throw new UnfurlError('too_big'); break; }
  }
  const out = new Uint8Array(Math.min(n, max)); let o = 0;
  for (const p of parts){ const take = Math.min(p.length, out.length - o); out.set(p.subarray(0, take), o); o += take; if (o >= out.length) break; }
  return out;
}
async function getJson(url, opts){
  const r = await safeFetch(url, { ...opts, accept: 'application/json', maxBytes: JSON_MAX, truncate: false });
  if (!r.ok) return { status: r.status, json: null };
  try { return { status: r.status, json: JSON.parse(r.text()) }; } catch { return { status: r.status, json: null }; }
}
const httpError = s => s === 404 || s === 410 ? 'not_found' : s === 401 || s === 403 ? 'private' : s === 429 ? 'rate_limited' : 'upstream';

/* ---------- per-source readers ---------- */
function base(url, source){
  return { ok: true, url, source, title: '', author: '', authorUrl: '', site: '', description: '', thumb: '', portrait: false, duration: null, embed: null, images: [], steps: [], note: null };
}

async function readYouTube(u, opts){
  const id = youtubeId(u); if (!id) return readWebsite(u, opts);
  const x = new URL(u), shorts = /^\/shorts\//.test(x.pathname), start = parseStart(x.searchParams.get('t') || x.searchParams.get('start'));
  const url = shorts ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`;
  const o = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, opts);
  if (!o.json) throw new UnfurlError(o.status === 401 || o.status === 403 ? 'private' : httpError(o.status));
  const r = base(url, 'YouTube'), img = n => `https://i.ytimg.com/vi/${id}/${n}.jpg`;
  r.title = clean(o.json.title, 160); r.author = clean(o.json.author_name, 80); r.authorUrl = o.json.author_url || '';
  r.portrait = shorts || (o.json.height > o.json.width);
  r.thumb = img('hqdefault');
  r.embed = { src: `https://www.youtube-nocookie.com/embed/${id}?rel=0&playsinline=1${start ? `&start=${start}` : ''}`, ratio: r.portrait ? 9 / 16 : 16 / 9 };
  // chapters + length come from the watch page; if YouTube shows a consent wall we still have the basics
  let desc = '';
  try {
    const p = await safeFetch(`https://www.youtube.com/watch?v=${id}`, { ...opts, maxBytes: YT_PAGE_MAX, headers: { cookie: 'CONSENT=YES+1; SOCS=CAI' } });
    if (p.ok){ const d = youtubePageData(p.text()); desc = d.description; r.duration = d.length; }
  } catch {}
  r.description = clean(desc, 300);
  // YouTube's own auto frames: hq1/hq2/hq3 are taken at roughly 25%, 50% and 75% of the video
  const frac = [null, .25, .5, .75];
  r.images = ['hqdefault', 'hq1', 'hq2', 'hq3'].map((n, i) => ({ src: img(n), t: r.duration && frac[i] ? Math.round(r.duration * frac[i]) : null, caption: i ? `Frame ${i}` : 'Cover' }));
  const frameAt = t => { if (!r.duration || t == null) return r.thumb; const k = Math.min(3, Math.max(1, Math.round(t / r.duration * 4))); return img('hq' + k); };
  const ch = chaptersFromText(desc);
  if (ch.length) r.steps = ch.map(c => ({ t: c.t, text: c.text, image: frameAt(c.t), href: `https://www.youtube.com/watch?v=${id}&t=${c.t}s` }));
  else r.steps = numberedSteps(desc).map(s => ({ t: null, text: s.text, image: '', href: url }));
  return r;
}

async function readTikTok(u, opts){
  let url = u;
  if (!tiktokId(url)){ // short links: vm.tiktok.com/x, tiktok.com/t/x
    const p = await safeFetch(url, { ...opts, maxBytes: 64_000 });
    url = p.url;
    if (!tiktokId(url)) return readWebsite(url, opts, 'TikTok');
  }
  url = stripTracking(url).replace(/\?$/, '');
  const id = tiktokId(url);
  const o = await getJson(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`, opts);
  if (!o.json || o.json.status_msg) throw new UnfurlError(o.json?.status_msg ? 'private' : httpError(o.status));
  const r = base(url, 'TikTok');
  r.title = clean(o.json.title, 160) || 'TikTok';
  r.author = o.json.author_unique_id ? '@' + o.json.author_unique_id : clean(o.json.author_name, 80);
  r.authorUrl = o.json.author_url || '';
  r.thumb = absUrl(o.json.thumbnail_url, url); r.portrait = true;
  r.images = r.thumb ? [{ src: r.thumb, t: null, caption: 'Cover' }] : [];
  const vid = o.json.embed_product_id || id;
  if (vid) r.embed = { src: `https://www.tiktok.com/player/v1/${vid}?rel=0&description=1`, ratio: 9 / 16 };
  r.steps = numberedSteps(o.json.title).map(s => ({ t: null, text: s.text, image: '', href: url }));
  r.note = 'expiring_thumb'; // TikTok picture links expire, the client keeps its own copy
  return r;
}

async function readInstagram(u, opts){
  const ig = instagramCode(u);
  if (!ig) return readWebsite(u, opts, 'Instagram');
  const url = `https://www.instagram.com/${ig.kind === 'p' ? 'p' : ig.kind === 'tv' ? 'tv' : 'reel'}/${ig.code}/`;
  const r = base(url, 'Instagram');
  r.portrait = ig.kind !== 'p';
  r.embed = { src: `https://www.instagram.com/${ig.kind === 'p' ? 'p' : 'reel'}/${ig.code}/embed/captioned/`, ratio: ig.kind === 'p' ? 4 / 5 : 9 / 16, tall: true };
  r.title = ig.kind === 'p' ? 'Instagram post' : 'Instagram reel';
  let got = false;
  if (opts.env && opts.env.META_TOKEN){
    try {
      const o = await getJson(`https://graph.facebook.com/v21.0/instagram_oembed?url=${encodeURIComponent(url)}&omitscript=true&access_token=${encodeURIComponent(opts.env.META_TOKEN)}`, opts);
      if (o.json && !o.json.error){
        if (o.json.title) r.title = clean(o.json.title, 160);
        if (o.json.author_name) r.author = '@' + String(o.json.author_name).replace(/^@/, '');
        if (o.json.thumbnail_url){ r.thumb = absUrl(o.json.thumbnail_url, url); got = true; }
      }
    } catch {}
  }
  if (!got){
    try {
      const p = await safeFetch(url, opts);
      if (p.ok && p.type.includes('html')){
        const m = parseMeta(p.text(), p.url);
        if (m.image){ r.thumb = m.image; got = true; }
        // og:title looks like 'Name on Instagram: "caption"'; og:description like '12 likes - handle on May 1, 2025: "caption"'
        const cap = (m.title.match(/on Instagram:\s*["“](.+?)["”]?$/) || m.description.match(/:\s*["“](.+?)["”]?\.?$/) || [])[1];
        const who = (m.description.match(/-\s*([\w.]+)\s+on\s/) || m.title.match(/\(@([\w.]+)\)/) || [])[1];
        if (cap) r.title = clean(cap, 160); else if (m.title && !/^instagram$/i.test(m.title) && !/login/i.test(m.title)) r.title = m.title;
        if (who) r.author = '@' + who;
      }
    } catch {}
  }
  r.images = r.thumb ? [{ src: r.thumb, t: null, caption: 'Cover' }] : [];
  r.steps = [];
  r.note = got ? 'expiring_thumb' : (opts.env && opts.env.META_TOKEN ? 'no_preview' : 'needs_token');
  return r;
}

async function readPinterest(u, opts){
  let url = u;
  if (!pinterestId(url)){ // pin.it short links and boards
    if (/^pin\.it$/i.test(new URL(url).hostname)){ const p = await safeFetch(url, { ...opts, maxBytes: 64_000 }); url = p.url; }
    if (!pinterestId(url)) return readWebsite(url, opts, 'Pinterest');
  }
  const id = pinterestId(url);
  url = `https://www.pinterest.com/pin/${id}/`;
  const r = base(url, 'Pinterest');
  r.embed = { src: `https://assets.pinterest.com/ext/embed.html?id=${id}`, ratio: 2 / 3, tall: true };
  r.portrait = true;
  try {
    const o = await getJson(`https://www.pinterest.com/oembed.json?url=${encodeURIComponent(url)}`, opts);
    if (o.json){ r.title = clean(o.json.title, 160); r.author = clean(o.json.author_name, 80); r.authorUrl = o.json.author_url || ''; r.thumb = absUrl(o.json.thumbnail_url, url); }
  } catch {}
  let html = '';
  if (!r.thumb || !r.title){
    const p = await safeFetch(url, opts);
    if (!p.ok) throw new UnfurlError(httpError(p.status));
    html = p.text();
    const m = parseMeta(html, p.url);
    r.title = r.title || m.title.replace(/\s*\|\s*Pinterest$/i, ''); r.description = m.description; r.thumb = r.thumb || m.image;
    if (m.imageW && m.imageH) r.portrait = m.imageH >= m.imageW;
  }
  if (!r.title || /^pinterest$/i.test(r.title)) r.title = 'Pinterest pin';
  r.images = r.thumb ? [{ src: r.thumb.replace(/\/(236x|474x|564x)\//, '/736x/'), t: null, caption: 'Pin' }] : [];
  if (r.thumb) r.thumb = r.images[0].src;
  if (!r.thumb) r.note = 'no_preview';
  return r;
}

async function readWebsite(u, opts, source = 'Website'){
  const p = await safeFetch(u, opts);
  if (!p.ok) throw new UnfurlError(httpError(p.status));
  const r = base(stripTracking(p.url), source);
  if (p.type.startsWith('image/') && !p.type.includes('svg')){ // a direct picture link
    r.thumb = p.url; r.title = decodeURIComponent(new URL(p.url).pathname.split('/').pop() || 'Picture').replace(/\.\w+$/, '').replace(/[-_]+/g, ' ');
    r.images = [{ src: p.url, t: null, caption: '' }];
    return r;
  }
  if (p.type && !/html|xml|text\/plain/.test(p.type)) throw new UnfurlError('unsupported', p.type);
  const html = p.text(), m = parseMeta(html, p.url);
  const ld = stepsFromJsonLd(jsonLdNodes(html), p.url);
  r.title = m.title || (ld && ld.title) || new URL(p.url).hostname.replace(/^www\./, '');
  r.description = m.description; r.site = m.site || new URL(p.url).hostname.replace(/^www\./, '');
  r.author = m.author || (ld && ld.author) || '';
  r.thumb = m.image || (ld && ld.image) || '';
  if (m.imageW && m.imageH) r.portrait = m.imageH > m.imageW * 1.1;
  if (m.canonical && new URL(m.canonical).hostname === new URL(p.url).hostname) r.url = stripTracking(m.canonical);
  r.images = pageImages(html, p.url, [r.thumb && { src: r.thumb, caption: r.title }, ...((ld && ld.steps) || []).map(s => s.image && { src: s.image, caption: s.text })]).map(i => ({ ...i, t: null }));
  if (!r.thumb && r.images.length) r.thumb = r.images[0].src;
  r.steps = ld ? ld.steps.map(s => ({ t: null, text: s.text, image: s.image, href: s.href || '' })) : [];
  if (!r.thumb) r.note = 'no_preview';
  return r;
}

/* ---------- entry ---------- */
export async function unfurl(input, { fetch: f = fetch, env = {}, now = Date.now } = {}){
  let source = 'Website', url = '';
  try {
    const u = safeUrl(findUrl(input) || input);
    url = stripTracking(u.toString()); source = sourceOf(url);
    const opts = { fetch: f, env, deadline: now() + DEADLINE_MS };
    const read = { YouTube: readYouTube, TikTok: readTikTok, Instagram: readInstagram, Pinterest: readPinterest }[source] || readWebsite;
    const r = await read(url, opts);
    r.images = (r.images || []).filter(i => i && i.src).slice(0, MAX_IMAGES);
    r.steps = (r.steps || []).slice(0, MAX_STEPS);
    return r;
  } catch (e){
    const code = e instanceof UnfurlError ? e.code : 'upstream';
    return { ok: false, error: code, url: url || String(input || '').slice(0, 500), source };
  }
}
