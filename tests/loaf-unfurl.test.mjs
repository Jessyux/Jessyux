// Loafboard link import (worker/loaf-unfurl.mjs). No network: every request goes to a fake fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  safeUrl, findUrl, stripTracking, sourceOf, youtubeId, parseStart, instagramCode, pinterestId, tiktokId,
  parseMeta, pageImages, jsonLdNodes, stepsFromJsonLd, chaptersFromText, numberedSteps, youtubePageData,
  decodeEntities, safeFetch, unfurl,
} from '../worker/loaf-unfurl.mjs';

/* fake fetch: routes maps a URL prefix to a response spec or a function(url, init) */
function fakeFetch(routes, log = []){
  return async (url, init) => {
    log.push(url);
    const key = Object.keys(routes).filter(k => url.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    if (!key) return new Response('nope', { status: 404 });
    let r = routes[key]; if (typeof r === 'function') r = await r(url, init);
    if (r instanceof Response) return r;
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.json);
    return new Response(body, { status: r.status || 200, headers: { 'content-type': r.type || (r.json ? 'application/json' : 'text/html; charset=utf-8'), ...(r.headers || {}) } });
  };
}

test('safeUrl blocks private, local and odd targets', () => {
  for (const bad of ['https://127.0.0.1/', 'https://10.0.0.5/x', 'https://2130706433/', 'https://0x7f.0.0.1/', 'https://[::1]/', 'https://localhost/',
    'https://printer.local/', 'https://db.internal/', 'https://intranet/', 'https://a:b@example.com/', 'https://example.com:8080/', 'https://169.254.169.254/latest/meta-data'])
    assert.throws(() => safeUrl(bad), e => e.code === 'blocked', bad);
  for (const bad of ['ftp://example.com/', 'javascript:alert(1)', 'file:///etc/passwd', 'not a url'])
    assert.throws(() => safeUrl(bad), e => e.code === 'bad_url', bad);
  assert.equal(safeUrl('http://example.com/a#b').toString(), 'https://example.com/a');
  assert.equal(safeUrl('https://example.com:443/').toString(), 'https://example.com/');
});

test('findUrl pulls a link out of shared text', () => {
  assert.equal(findUrl('Look at this! https://vm.tiktok.com/ZMabc/ so cute'), 'https://vm.tiktok.com/ZMabc/');
  assert.equal(findUrl('(https://example.com/x).'), 'https://example.com/x');
  assert.equal(findUrl('example.com/recipe'), 'https://example.com/recipe');
  assert.equal(findUrl('hello there'), '');
});

test('source and id parsing', () => {
  assert.equal(sourceOf('https://youtu.be/dQw4w9WgXcQ'), 'YouTube');
  assert.equal(sourceOf('https://m.youtube.com/watch?v=dQw4w9WgXcQ'), 'YouTube');
  assert.equal(sourceOf('https://vm.tiktok.com/ZMabc/'), 'TikTok');
  assert.equal(sourceOf('https://www.instagram.com/reel/C1a2b3c4d5/'), 'Instagram');
  assert.equal(sourceOf('https://pin.it/3xYz'), 'Pinterest');
  assert.equal(sourceOf('https://au.pinterest.com/pin/123456789/'), 'Pinterest');
  assert.equal(sourceOf('https://notyoutube.com/x'), 'Website');
  assert.equal(youtubeId('https://youtu.be/dQw4w9WgXcQ?t=42'), 'dQw4w9WgXcQ');
  assert.equal(youtubeId('https://www.youtube.com/shorts/abcdefghijk'), 'abcdefghijk');
  assert.equal(youtubeId('https://www.youtube.com/watch?v=short'), '');
  assert.equal(parseStart('1m30s'), 90); assert.equal(parseStart('75'), 75); assert.equal(parseStart('1h0m5s'), 3605); assert.equal(parseStart('x'), null);
  assert.deepEqual(instagramCode('https://www.instagram.com/p/CxYz123AbC/?igsh=1'), { kind: 'p', code: 'CxYz123AbC' });
  assert.deepEqual(instagramCode('https://www.instagram.com/someone/reel/CxYz123AbC/'), { kind: 'reel', code: 'CxYz123AbC' });
  assert.equal(instagramCode('https://www.instagram.com/someone/'), null);
  assert.equal(pinterestId('https://www.pinterest.com/pin/pastel-nursery--1234567890123/'), '1234567890123');
  assert.equal(pinterestId('https://www.pinterest.com/pin/99360735500167749/'), '99360735500167749');
  assert.equal(tiktokId('https://www.tiktok.com/@scout2015/video/6718335390845095173'), '6718335390845095173');
  assert.equal(stripTracking('https://ex.com/a?utm_source=x&id=2&fbclid=9'), 'https://ex.com/a?id=2');
});

test('parseMeta reads OpenGraph, twitter and fallbacks', () => {
  const html = `<html><head><title>Fallback &amp; title</title>
    <meta property="og:title" content="Easy Focaccia &#8211; Crumb &amp; Co">
    <meta name="description" content="A soft, bubbly bake.">
    <meta property='og:image' content='/img/focaccia.jpg'>
    <meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
    <meta property="og:site_name" content="Crumb">
    <meta name="author" content="Nina Baker">
    <link rel="icon" href="/favicon.png"><link rel="canonical" href="https://crumb.example/focaccia">
  </head><body></body></html>`;
  const m = parseMeta(html, 'https://crumb.example/focaccia?utm_source=x');
  assert.equal(m.title, 'Easy Focaccia – Crumb & Co');
  assert.equal(m.description, 'A soft, bubbly bake.');
  assert.equal(m.image, 'https://crumb.example/img/focaccia.jpg');
  assert.equal(m.site, 'Crumb'); assert.equal(m.author, 'Nina Baker');
  assert.equal(m.icon, 'https://crumb.example/favicon.png');
  assert.equal(m.canonical, 'https://crumb.example/focaccia');
  assert.equal(parseMeta('<title>Only</title>', 'https://x.example/').title, 'Only');
  assert.equal(decodeEntities('&lt;b&gt; &#x1F431; &unknown;'), '<b> 🐱 &unknown;');
});

test('pageImages skips icons and tiny pictures, picks the biggest srcset and dedupes sizes', () => {
  const html = `<img src="/logo.png"><img src="/a.jpg" width="40" height="40">
    <img src="/photo-300x200.jpg" srcset="/photo-300x200.jpg 300w, /photo.jpg 1200w" alt="Shelf">
    <img data-src="/photo.jpg"><img src="data:image/gif;base64,xx"><img src="/b.svg"><img src="http://cdn.example/c.webp" alt="Rug">`;
  const imgs = pageImages(html, 'https://home.example/post', [{ src: '/cover.jpg', caption: 'Cover' }]);
  assert.deepEqual(imgs.map(i => i.src), ['https://home.example/cover.jpg', 'https://home.example/photo.jpg', 'https://cdn.example/c.webp']);
  assert.equal(imgs[1].caption, 'Shelf');
});

test('JSON-LD Recipe and HowTo become steps', () => {
  const recipe = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},
    {"@type":["Recipe"],"name":"Focaccia","author":{"@type":"Person","name":"Nina"},"image":["https://x.example/f.jpg"],
     "recipeInstructions":[{"@type":"HowToSection","name":"Dough","itemListElement":[
       {"@type":"HowToStep","text":"Mix flour &amp; water.","image":{"url":"/s1.jpg"},"url":"https://x.example/f#s1"},
       {"@type":"HowToStep","text":"Rest 30 minutes."}]},
       {"@type":"HowToStep","name":"Bake","text":"Bake at 230°C."}]}]}</script>`;
  const r = stepsFromJsonLd(jsonLdNodes(recipe), 'https://x.example/f');
  assert.equal(r.title, 'Focaccia'); assert.equal(r.author, 'Nina'); assert.equal(r.image, 'https://x.example/f.jpg');
  assert.deepEqual(r.steps.map(s => s.text), ['Mix flour & water.', 'Rest 30 minutes.', 'Bake at 230°C.']);
  assert.equal(r.steps[0].image, 'https://x.example/s1.jpg'); assert.equal(r.steps[0].href, 'https://x.example/f#s1');
  const howto = `<script type="application/ld+json">[{"@type":"HowTo","name":"Cloud wall","step":"Tape the edges.\\nRoll the base."}]</script>`;
  assert.deepEqual(stepsFromJsonLd(jsonLdNodes(howto), 'https://x.example/').steps.map(s => s.text), ['Tape the edges.', 'Roll the base.']);
  assert.equal(stepsFromJsonLd(jsonLdNodes('<script type="application/ld+json">{broken</script>'), 'https://x.example/'), null);
});

test('chapters and numbered steps from captions', () => {
  const desc = 'My bake!\n0:00 Intro\n1:05 - Mix the dough\n(4:30) Stretch and fold\n1:02:03 Bake\nNot a chapter 99';
  assert.deepEqual(chaptersFromText(desc), [{ t: 0, text: 'Intro' }, { t: 65, text: 'Mix the dough' }, { t: 270, text: 'Stretch and fold' }, { t: 3723, text: 'Bake' }]);
  assert.deepEqual(chaptersFromText('only 0:10 one'), []);
  assert.deepEqual(numberedSteps('Easy cat 🧶 1. Magic ring 2. Increase 3) Stuff it').map(s => s.text), ['Magic ring', 'Increase', 'Stuff it']);
  assert.deepEqual(numberedSteps('1. only one'), []);
  const page = 'var x = {"lengthSeconds":"900","shortDescription":"0:00 Intro\\n2:00 Shape \\"boule\\""};';
  assert.deepEqual(youtubePageData(page), { description: '0:00 Intro\n2:00 Shape "boule"', length: 900 });
});

test('safeFetch re-checks every redirect and caps size', async () => {
  const f = fakeFetch({
    'https://short.example/': () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/admin' } }),
    'https://hop.example/': () => new Response(null, { status: 301, headers: { location: 'http://dest.example/page' } }),
    'https://dest.example/page': { body: 'x'.repeat(5000) },
    'https://big.example/': { body: 'y'.repeat(5000), headers: { 'content-length': '5000' } },
  });
  await assert.rejects(safeFetch('https://short.example/', { fetch: f }), e => e.code === 'blocked');
  const r = await safeFetch('https://hop.example/', { fetch: f, maxBytes: 1000 });
  assert.equal(r.url, 'https://dest.example/page'); assert.equal(r.bytes.length, 1000);
  await assert.rejects(safeFetch('https://big.example/', { fetch: f, maxBytes: 1000, truncate: false }), e => e.code === 'too_big');
  const loop = fakeFetch({ 'https://loop.example/': () => new Response(null, { status: 302, headers: { location: '/again' } }) });
  await assert.rejects(safeFetch('https://loop.example/', { fetch: loop }), e => e.code === 'upstream');
  // AbortSignal.timeout does not keep Node alive, so a plain timer holds the loop open meanwhile
  const slow = async (u, init) => new Promise((_, rej) => { const keep = setTimeout(() => {}, 2000); init.signal.addEventListener('abort', () => { clearTimeout(keep); rej(Object.assign(new Error('t'), { name: 'TimeoutError' })); }); });
  await assert.rejects(safeFetch('https://slow.example/', { fetch: slow, deadline: Date.now() + 50 }), e => e.code === 'timeout');
});

test('unfurl: YouTube uses oEmbed, chapters and auto frames', async () => {
  const log = [];
  const f = fakeFetch({
    'https://www.youtube.com/oembed': { json: { title: 'Easy Focaccia', author_name: 'Crumb', author_url: 'https://www.youtube.com/@crumb', width: 200, height: 113 } },
    'https://www.youtube.com/watch': { body: '{"lengthSeconds":"800","shortDescription":"0:00 Intro\\n3:20 Mix\\n6:40 Bake"}' },
  }, log);
  const r = await unfurl('https://youtu.be/dQw4w9WgXcQ?t=1m&si=abc', { fetch: f });
  assert.equal(r.ok, true); assert.equal(r.source, 'YouTube');
  assert.equal(r.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(r.title, 'Easy Focaccia'); assert.equal(r.author, 'Crumb'); assert.equal(r.duration, 800);
  assert.equal(r.thumb, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  assert.match(r.embed.src, /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?.*start=60/);
  assert.equal(r.images.length, 4); assert.equal(r.images[2].t, 400);
  assert.deepEqual(r.steps.map(s => [s.t, s.text]), [[0, 'Intro'], [200, 'Mix'], [400, 'Bake']]);
  assert.equal(r.steps[1].href, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=200s');
  assert.ok(log.every(u => u.startsWith('https://www.youtube.com/')));
});

test('unfurl: YouTube private or missing video', async () => {
  const f = fakeFetch({ 'https://www.youtube.com/oembed': { status: 401, body: 'Unauthorized' } });
  assert.deepEqual(await unfurl('https://www.youtube.com/watch?v=aaaaaaaaaaa', { fetch: f }), { ok: false, error: 'private', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', source: 'YouTube' });
  const g = fakeFetch({ 'https://www.youtube.com/oembed': { status: 404, body: 'Not Found' } });
  assert.equal((await unfurl('https://youtu.be/aaaaaaaaaaa', { fetch: g })).error, 'not_found');
});

test('unfurl: TikTok short link follows the redirect, then oEmbed', async () => {
  const f = fakeFetch({
    'https://vm.tiktok.com/ZMabc/': () => new Response(null, { status: 301, headers: { location: 'https://www.tiktok.com/@nina/video/7300000000000000001?is_from_webapp=1&_r=1' } }),
    'https://www.tiktok.com/@nina/video/': { body: '<html></html>' },
    'https://www.tiktok.com/oembed': { json: { title: 'Nursery tour 1. Paint 2. Shelves', author_name: 'Nina', author_unique_id: 'nestwithnina', author_url: 'https://www.tiktok.com/@nestwithnina', thumbnail_url: 'https://p16-sign.tiktokcdn.com/obj/abc.jpeg?x-expires=1', embed_product_id: '7300000000000000001' } },
  });
  const r = await unfurl('Look https://vm.tiktok.com/ZMabc/', { fetch: f });
  assert.equal(r.ok, true); assert.equal(r.source, 'TikTok');
  assert.equal(r.url, 'https://www.tiktok.com/@nina/video/7300000000000000001');
  assert.equal(r.author, '@nestwithnina'); assert.equal(r.portrait, true);
  assert.equal(r.embed.src, 'https://www.tiktok.com/player/v1/7300000000000000001?rel=0&description=1');
  assert.deepEqual(r.steps.map(s => s.text), ['Paint', 'Shelves']);
  assert.equal(r.note, 'expiring_thumb');
});

test('unfurl: Instagram without a token falls back to page tags, then to an embed only', async () => {
  const f = fakeFetch({
    'https://www.instagram.com/reel/CxYz123AbC/': { body: `<meta property="og:title" content="Nina on Instagram: &quot;Cloud wall in 3 steps&quot;">
      <meta property="og:description" content="1,204 likes, 33 comments - nestwithnina on May 1, 2026: &quot;Cloud wall in 3 steps&quot;.">
      <meta property="og:image" content="https://scontent.cdninstagram.com/v/t51/abc.jpg?oe=1">` },
  });
  const r = await unfurl('https://www.instagram.com/reel/CxYz123AbC/?igsh=zz', { fetch: f });
  assert.equal(r.ok, true); assert.equal(r.title, 'Cloud wall in 3 steps'); assert.equal(r.author, '@nestwithnina');
  assert.equal(r.thumb, 'https://scontent.cdninstagram.com/v/t51/abc.jpg?oe=1');
  assert.equal(r.embed.src, 'https://www.instagram.com/reel/CxYz123AbC/embed/captioned/');
  const login = fakeFetch({ 'https://www.instagram.com/p/': { body: '<title>Instagram</title>' } });
  const r2 = await unfurl('https://www.instagram.com/p/CxYz123AbC/', { fetch: login });
  assert.equal(r2.ok, true); assert.equal(r2.title, 'Instagram post'); assert.equal(r2.thumb, ''); assert.equal(r2.note, 'needs_token');
});

test('unfurl: Instagram with META_TOKEN uses the Graph oEmbed', async () => {
  const log = [];
  const f = fakeFetch({ 'https://graph.facebook.com/': { json: { title: 'Desk tour', author_name: 'deskdreamer', thumbnail_url: 'https://scontent.cdninstagram.com/t.jpg' } } }, log);
  const r = await unfurl('https://www.instagram.com/p/CxYz123AbC/', { fetch: f, env: { META_TOKEN: 'app|secret' } });
  assert.equal(r.title, 'Desk tour'); assert.equal(r.author, '@deskdreamer'); assert.equal(r.note, 'expiring_thumb');
  assert.equal(log.length, 1); assert.match(log[0], /access_token=app%7Csecret/);
});

test('unfurl: Pinterest oEmbed, falls back to page tags and upsizes the picture', async () => {
  const f = fakeFetch({
    'https://www.pinterest.com/oembed.json': { status: 404, body: '' },
    'https://www.pinterest.com/pin/99360735500167749/': { body: '<meta property="og:title" content="Spring nails | Pinterest"><meta property="og:image" content="https://i.pinimg.com/236x/ab/cd/ef.jpg">' },
  });
  const r = await unfurl('https://au.pinterest.com/pin/99360735500167749/', { fetch: f });
  assert.equal(r.ok, true); assert.equal(r.url, 'https://www.pinterest.com/pin/99360735500167749/');
  assert.equal(r.title, 'Spring nails'); assert.equal(r.thumb, 'https://i.pinimg.com/736x/ab/cd/ef.jpg');
  assert.equal(r.embed.src, 'https://assets.pinterest.com/ext/embed.html?id=99360735500167749');
});

test('unfurl: website with a recipe card, gallery images and canonical url', async () => {
  const page = `<head><title>x</title><meta property="og:title" content="Paint a cloud wall"><meta property="og:image" content="https://soft.example/cover.jpg">
    <link rel="canonical" href="https://soft.example/cloud-wall"></head><body>
    <script type="application/ld+json">{"@type":"HowTo","name":"Cloud wall","step":[{"@type":"HowToStep","text":"Tape it."},{"@type":"HowToStep","text":"Sponge clouds.","image":"https://soft.example/s2.jpg"}]}</script>
    <img src="https://soft.example/room.jpg" alt="Finished room"></body>`;
  const f = fakeFetch({ 'https://soft.example/': { body: page } });
  const r = await unfurl('soft.example/cloud-wall?utm_source=pin', { fetch: f });
  assert.equal(r.ok, true); assert.equal(r.source, 'Website'); assert.equal(r.url, 'https://soft.example/cloud-wall');
  assert.equal(r.title, 'Paint a cloud wall'); assert.equal(r.thumb, 'https://soft.example/cover.jpg');
  assert.deepEqual(r.steps.map(s => s.text), ['Tape it.', 'Sponge clouds.']);
  assert.deepEqual(r.images.map(i => i.src), ['https://soft.example/cover.jpg', 'https://soft.example/s2.jpg', 'https://soft.example/room.jpg']);
});

test('unfurl: direct picture, unsupported file, errors', async () => {
  const f = fakeFetch({
    'https://cdn.example/pastel-shelf.jpg': { body: 'img', type: 'image/jpeg' },
    'https://docs.example/file.pdf': { body: '%PDF', type: 'application/pdf' },
    'https://gone.example/': { status: 410, body: '' },
  });
  const pic = await unfurl('https://cdn.example/pastel-shelf.jpg', { fetch: f });
  assert.equal(pic.ok, true); assert.equal(pic.title, 'pastel shelf'); assert.equal(pic.thumb, 'https://cdn.example/pastel-shelf.jpg');
  assert.equal((await unfurl('https://docs.example/file.pdf', { fetch: f })).error, 'unsupported');
  assert.equal((await unfurl('https://gone.example/', { fetch: f })).error, 'not_found');
  assert.equal((await unfurl('https://192.168.1.1/', { fetch: f })).error, 'blocked');
  assert.equal((await unfurl('just words', { fetch: f })).error, 'bad_url');
});
