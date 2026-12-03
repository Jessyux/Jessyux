// Runs yt-dlp and ffmpeg. Arguments are always passed as arrays (never through a shell).
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseSceneTimes, dedupeTimes, fillGaps, parseCaptions, segmentTranscript, matchFrames, chaptersFromDescription, MAX_SECONDS } from './pipeline.mjs';

function run(cmd, args, { timeout = 120000, cwd } = {}){
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const to = setTimeout(() => { p.kill('SIGKILL'); reject(Object.assign(new Error(`${cmd} timed out`), { code: 'timeout' })); }, timeout);
    p.stdout.on('data', d => { out += d; if (out.length > 5e6) out = out.slice(-5e6); });
    p.stderr.on('data', d => { err += d; if (err.length > 5e6) err = err.slice(-5e6); });
    p.on('error', e => { clearTimeout(to); reject(e); });
    p.on('close', code => { clearTimeout(to); code === 0 ? resolve({ out, err }) : reject(Object.assign(new Error(err.split('\n').filter(Boolean).slice(-3).join(' ') || `${cmd} exited ${code}`), { code: 'failed', stderr: err })); });
  });
}

// Download a small copy plus captions. COOKIES_FILE (Netscape format) is needed for most Instagram
// reels and for age-gated or bot-checked YouTube videos.
export async function download(url, dir, env = process.env){
  await mkdir(dir, { recursive: true });
  const args = [
    '--no-playlist', '--no-warnings', '--no-progress', '--max-filesize', '150M',
    '--match-filter', `duration<=${MAX_SECONDS}`,
    '-f', 'worst[height>=240]/worst[ext=mp4]/worst',
    '--write-auto-subs', '--write-subs', '--sub-langs', 'en.*,en', '--sub-format', 'vtt/srt/best',
    '--write-info-json', '--socket-timeout', '20', '-o', join(dir, 'video.%(ext)s'),
  ];
  if (env.COOKIES_FILE) args.push('--cookies', env.COOKIES_FILE);
  if (env.YTDLP_PROXY) args.push('--proxy', env.YTDLP_PROXY);
  args.push('--', url);
  try { await run(env.YTDLP || 'yt-dlp', args, { timeout: 180000 }); }
  catch (e){
    const s = String(e.stderr || e.message);
    e.reason = /login|cookies|rate-limit|empty media|authenticat/i.test(s) ? 'login_required'
      : /private|unavailable|removed|not available/i.test(s) ? 'unavailable'
      : /does not pass filter|duration/i.test(s) ? 'too_long'
      : e.code === 'timeout' ? 'timeout' : 'download_failed';
    throw e;
  }
  const files = await readdir(dir), video = files.find(f => /^video\.(mp4|webm|mkv|mov)$/.test(f));
  if (!video) throw Object.assign(new Error('No video file'), { reason: 'download_failed' });
  const cap = files.find(f => /\.(vtt|srt)$/.test(f));
  let info = {}; try { info = JSON.parse(await readFile(join(dir, 'video.info.json'), 'utf8')); } catch {}
  return { video: join(dir, video), captions: cap ? await readFile(join(dir, cap), 'utf8') : '', info };
}

export async function probeDuration(file){
  const { out } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { timeout: 30000 });
  return parseFloat(out) || 0;
}

// Scene changes (threshold 0.3 catches cuts, 0.15 also catches slower transitions), then a jpeg per time.
export async function sceneTimes(file, duration, threshold = 0.3){
  const { err } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vf', `select='gt(scene,${threshold})',showinfo`, '-an', '-f', 'null', '-'], { timeout: 180000 });
  return dedupeTimes(parseSceneTimes(err), duration);
}
export async function cutFrame(file, t, out, width = 480){
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', out], { timeout: 30000 });
}

// Whole job: returns { duration, title, author, steps:[{t,text,frame}], frames:[{t,scene,file}] }.
// draft(segments, info) is optional (AI step drafting); without it steps are the speaker's own words.
export async function processVideo(url, dir, { env = process.env, draft } = {}){
  const dl = await download(url, dir, env);
  const duration = (await probeDuration(dl.video)) || dl.info.duration || 0;
  if (!duration) throw Object.assign(new Error('Unreadable video'), { reason: 'download_failed' });
  if (duration > MAX_SECONDS + 5) throw Object.assign(new Error('Too long'), { reason: 'too_long' });
  let scenes = await sceneTimes(dl.video, duration, 0.3);
  if (scenes.length < 3) scenes = dedupeTimes([...scenes, ...(await sceneTimes(dl.video, duration, 0.12))], duration);
  const times = fillGaps(scenes, duration), sceneSet = new Set(scenes.map(t => +t.toFixed(2)));
  const frames = [];
  for (let i = 0; i < times.length && i < 60; i++){
    const file = `f${String(i).padStart(2, '0')}.jpg`;
    await cutFrame(dl.video, times[i], join(dir, file));
    frames.push({ t: times[i], scene: sceneSet.has(times[i]), file });
  }
  const cues = parseCaptions(dl.captions);
  let raw = chaptersFromDescription(dl.info.description).map(c => ({ t: c.t, text: c.text }));
  if (!raw.length) raw = segmentTranscript(cues, { breaks: scenes, minChars: 20 });
  if (draft && cues.length) { try { raw = (await draft(segmentTranscript(cues, { pause: 1.5, maxChars: 400, breaks: scenes, minChars: 20 }), dl.info)) || raw; } catch {} }
  const steps = matchFrames(raw, frames);
  return { duration: Math.round(duration), title: dl.info.title || '', author: dl.info.uploader ? '@' + String(dl.info.uploader).replace(/^@/, '') : '', hasTranscript: cues.length > 0, steps, frames };
}
export async function cleanup(dir){ await rm(dir, { recursive: true, force: true }); }
export const sizeOf = async f => (await stat(f)).size;
