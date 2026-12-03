import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkVideoUrl, parseSceneTimes, dedupeTimes, fillGaps, parseCaptions, segmentTranscript, matchFrames, chaptersFromDescription } from '../video-service/pipeline.mjs';
import { sceneTimes, cutFrame, probeDuration } from '../video-service/extract.mjs';

test('only https video hosts are accepted', () => {
  assert.equal(checkVideoUrl('http://www.instagram.com/reel/abc/'), 'https://www.instagram.com/reel/abc/');
  assert.equal(checkVideoUrl('https://vm.tiktok.com/ZM1/'), 'https://vm.tiktok.com/ZM1/');
  for (const bad of ['https://evil.com/?u=youtube.com', 'https://youtube.com.evil.com/x', 'file:///etc/passwd', 'https://a:b@youtube.com/', 'https://127.0.0.1/', 'nope']) assert.equal(checkVideoUrl(bad), null, bad);
});

test('scene times: parse, dedupe, fill gaps', () => {
  assert.deepEqual(parseSceneTimes('n:0 pts:1 pts_time:4.5 x\nn:1 pts_time:4.9 y\nn:2 pts_time:30 z'), [4.5, 4.9, 30]);
  assert.deepEqual(dedupeTimes([4.5, 4.9, 30, 0.1, 99.8], 100), [4.5, 30]);
  const f = fillGaps([30], 100, 20);
  assert.ok(f.includes(30) && f[0] === 1 && f.length >= 4 && f.every((t, i) => !i || t > f[i - 1]));
  assert.deepEqual(fillGaps([], 3, 20), [1]);
});

test('captions: auto-caption repeats merge, segments split on pauses', () => {
  const vtt = `WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nMix the flour\n\n00:00:02.000 --> 00:00:04.000 align:start\nMix the flour and water\n\n00:00:10.000 --> 00:00:12.000\n<c>Now</c> rest it for <00:00:11.000>thirty minutes</c> okay &amp; done`;
  const cues = parseCaptions(vtt);
  assert.deepEqual(cues.map(c => [c.start, c.text]), [[1, 'Mix the flour and water'], [10, 'Now rest it for thirty minutes okay & done']]);
  const segs = segmentTranscript(cues, { pause: 2.5, minChars: 10 });
  assert.equal(segs.length, 2); assert.equal(segs[1].t, 10);
});

test('chapters in a description win', () => {
  assert.deepEqual(chaptersFromDescription('hi\n0:00 Intro\n1:30 Mix\n5:00 Bake'), [{ t: 0, text: 'Intro' }, { t: 90, text: 'Mix' }, { t: 300, text: 'Bake' }]);
  assert.deepEqual(chaptersFromDescription('just 1:30 one'), []);
});

test('matching: the frame on screen as the step is said, new frame when the picture changes mid-step', () => {
  const frames = [{ t: 1, scene: false, file: 's' }, { t: 5, scene: true, file: 'a' }, { t: 12, scene: true, file: 'b' }, { t: 40, scene: false, file: 'd' }];
  const m = matchFrames([{ t: 1, text: 'one' }, { t: 4, text: 'two' }, { t: 11, text: 'three' }, { t: 14, text: 'four' }, { t: 100, text: 'five' }], frames);
  assert.deepEqual(m.map(s => s.frame), ['s', 'a', 'b', 'd', 'd']);
});
test('transcript segments also split when the scene changes', () => {
  const cues = [{ start: 0.5, end: 3.5, text: 'Start with the red base layer.' }, { start: 4.2, end: 7, text: 'Next add the blue sky section.' }];
  assert.equal(segmentTranscript(cues, { minChars: 10 }).length, 1);
  assert.equal(segmentTranscript(cues, { minChars: 10, breaks: [4] }).length, 2);
});

const ff = spawnSync('ffmpeg', ['-version']);
test('ffmpeg: finds the cuts in a 3 colour clip and cuts frames', { skip: ff.status !== 0 && 'ffmpeg not installed' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loaf-test-')), file = join(dir, 'v.mp4');
  const r = spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=3:r=10', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=3:r=10', '-f', 'lavfi', '-i', 'color=c=green:s=320x240:d=3:r=10',
    '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0', '-pix_fmt', 'yuv420p', file]);
  assert.equal(r.status, 0, String(r.stderr));
  const dur = await probeDuration(file); assert.ok(dur > 8.5 && dur < 9.5);
  const t = await sceneTimes(file, dur); assert.equal(t.length, 2); assert.ok(Math.abs(t[0] - 3) < .3 && Math.abs(t[1] - 6) < .3);
  await cutFrame(file, t[0], join(dir, 'f.jpg')); assert.ok((await readdir(dir)).includes('f.jpg'));
});
