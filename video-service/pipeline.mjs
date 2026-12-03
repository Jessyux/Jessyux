// Loafboard video service: pure helpers (parsing, dedupe, step building, frame matching).
// Anything that touches the network or runs a program lives in extract.mjs, so these can be tested alone.

export const MAX_SECONDS = 600;
export const ALLOWED_HOSTS = /(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|instagr\.am)$/i;

// https only, known video hosts only, no credentials or odd ports
export function checkVideoUrl(input){
  let u; try { u = new URL(String(input).trim()); } catch { return null; }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
  return ALLOWED_HOSTS.test(u.hostname.replace(/\.$/, '')) ? u.toString() : null;
}

// ffmpeg "showinfo" lines on stderr: "... pts_time:12.345 ..." -> [12.345, ...]
export function parseSceneTimes(stderr){
  const out = [], re = /pts_time:([\d.]+)/g; let m;
  while ((m = re.exec(stderr))) out.push(parseFloat(m[1]));
  return out;
}

// Merge scene times closer than minGap seconds (keeps the first), drop anything outside the video.
export function dedupeTimes(times, duration, minGap = 2){
  const out = [];
  [...times].sort((a, b) => a - b).forEach(t => {
    if (t < 0.5 || (duration && t > duration - 0.5)) return;
    if (!out.length || t - out[out.length - 1] >= minGap) out.push(t);
  });
  return out;
}

// Scene detection can find too few changes (talking head, slideshow with slow fades). Fill gaps so
// there is a frame at least every maxGap seconds.
export function fillGaps(times, duration, maxGap = 20){
  const first = +Math.min(1, duration / 2).toFixed(2), pts = [first, ...times, Math.max(first, duration - 0.5)], out = new Set([first, ...times.map(t => +t.toFixed(2))]);
  for (let i = 1; i < pts.length; i++){
    const a = pts[i - 1], b = pts[i], n = Math.floor((b - a) / maxGap);
    for (let k = 1; k <= n; k++) out.add(+(a + (b - a) * k / (n + 1)).toFixed(2));
  }
  return [...out].sort((a, b) => a - b);
}

const ts = s => s.split(':').reduce((a, b) => a * 60 + parseFloat(b.replace(',', '.')), 0);
const strip = s => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

// WebVTT or SRT -> [{ start, end, text }]. YouTube's auto captions repeat each line while it scrolls,
// so a cue that only extends the previous one is merged into it.
export function parseCaptions(text){
  const cues = [], blocks = String(text || '').replace(/\r/g, '').split(/\n\n+/);
  for (const b of blocks){
    const lines = b.split('\n'), i = lines.findIndex(l => l.includes('-->')); if (i < 0) continue;
    const [a, c] = lines[i].split('-->').map(x => x.trim().split(/\s+/)[0]);
    const body = strip(lines.slice(i + 1).join(' ')); if (!body) continue;
    const cue = { start: ts(a), end: ts(c), text: body }, last = cues[cues.length - 1];
    if (last && (cue.text === last.text || cue.text.startsWith(last.text))){ last.end = cue.end; last.text = cue.text; continue; }
    if (last && last.text.endsWith(cue.text)){ last.end = Math.max(last.end, cue.end); continue; }
    cues.push(cue);
  }
  return cues;
}

// Group caption cues into step-sized segments: a new segment starts after a pause, a long run of text,
// or when the picture changes (a scene change in `breaks`) so each new scene gets its own step.
// Used when no AI drafting is available; the text stays the speaker's own words.
export function segmentTranscript(cues, { pause = 2.5, maxChars = 220, minChars = 40, breaks = [] } = {}){
  const segs = []; let cur = null;
  for (const c of cues){
    const cut = cur && breaks.some(b => b > cur.start + 0.5 && b <= c.start + 0.5);
    if (cur && (c.start - cur.end > pause || cur.text.length >= maxChars || cut) && cur.text.length >= minChars){ segs.push(cur); cur = null; }
    if (!cur) cur = { start: c.start, end: c.end, text: c.text };
    else { cur.end = c.end; cur.text += ' ' + c.text; }
  }
  if (cur) segs.push(cur);
  return segs.map(s => ({ t: Math.round(s.start), end: s.end, text: s.text.length > 260 ? s.text.slice(0, 257).replace(/\s+\S*$/, '') + '…' : s.text }));
}

// Pick one frame per step: the frame that is on screen as the step is said (the latest frame at or
// before step start + `after` seconds, so a transition just after the words still counts). If an earlier
// step already uses that frame, take the first unused frame inside this step's own span instead, so
// each step shows something new whenever the video changes during it.
// frames = [{ t, scene, file }] sorted by t (scene changes plus a start frame and gap fillers).
export function matchFrames(steps, frames, { after = 1.5 } = {}){
  const used = new Set(), out = [];
  steps.forEach((s, i) => {
    const spanEnd = i + 1 < steps.length ? steps[i + 1].t : (s.end ?? Infinity);
    const onScreen = [...frames].reverse().find(f => f.t <= s.t + after) || frames[0];
    let pick = onScreen;
    if (pick && used.has(pick.t)) pick = frames.find(f => f.t > s.t && f.t < spanEnd && !used.has(f.t)) || pick;
    if (pick) used.add(pick.t);
    out.push({ ...s, frame: pick ? pick.file : null, frameT: pick ? pick.t : null });
  });
  return out;
}

// Chapters or numbered lines in a description ("0:00 Intro") beat transcript segmentation when present.
export function chaptersFromDescription(text){
  const out = [];
  String(text || '').split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*(?:[-•*▶►]\s*)?\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s*(?:[-–—:|.)]\s*)?(.{2,140})$/);
    if (m){ const t = Math.round(ts(m[1])); if (!out.some(c => c.t === t)) out.push({ t, text: m[2].trim() }); }
  });
  return out.length >= 2 ? out.sort((a, b) => a.t - b.t) : [];
}
