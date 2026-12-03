// HTTP front for the container. One job at a time (ffmpeg is the bottleneck), results returned inline.
//   POST /process  { "url": "https://www.instagram.com/reel/..." }  ->  { ok, duration, title, author, steps[], frames[] }
//   GET  /health
// Frames come back as small jpeg data URLs so the Worker can store them (R2) or hand them to the page.
// Env: SERVICE_TOKEN (required, shared secret), COOKIES_FILE (Instagram login cookies), ANTHROPIC_API_KEY (optional drafting).
import http from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkVideoUrl } from './pipeline.mjs';
import { processVideo, cleanup } from './extract.mjs';
import { makeDraft } from './draft.mjs';

const TOKEN = process.env.SERVICE_TOKEN || '';
let busy = false;
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };

export const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true });
  if (req.method !== 'POST' || req.url !== '/process') return send(res, 404, { ok: false, error: 'not_found' });
  if (!TOKEN || req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 401, { ok: false, error: 'unauthorised' });
  let body = ''; for await (const c of req){ body += c; if (body.length > 4096) return send(res, 413, { ok: false, error: 'too_big' }); }
  let url; try { url = checkVideoUrl(JSON.parse(body).url); } catch { url = null; }
  if (!url) return send(res, 400, { ok: false, error: 'bad_url' });
  if (busy) return send(res, 429, { ok: false, error: 'busy' });
  busy = true;
  const dir = await mkdtemp(join(tmpdir(), 'loaf-'));
  try {
    const r = await processVideo(url, dir, { draft: process.env.ANTHROPIC_API_KEY ? makeDraft(process.env.ANTHROPIC_API_KEY) : undefined });
    const data = {};
    for (const f of r.frames.slice(0, 40)) data[f.file] = 'data:image/jpeg;base64,' + (await readFile(join(dir, f.file))).toString('base64');
    send(res, 200, { ok: true, duration: r.duration, title: r.title, author: r.author, hasTranscript: r.hasTranscript,
      steps: r.steps.map(s => ({ t: s.t, text: s.text, frame: s.frame && data[s.frame] || null, frameT: s.frameT })),
      frames: r.frames.filter(f => data[f.file]).map(f => ({ t: f.t, scene: f.scene, src: data[f.file] })) });
  } catch (e) {
    send(res, e.reason === 'too_long' ? 422 : 502, { ok: false, error: e.reason || 'failed' });
  } finally { busy = false; await cleanup(dir); }
});
if (process.argv[1] && process.argv[1].endsWith('server.mjs')) server.listen(+process.env.PORT || 4000, () => console.log('video service up'));
