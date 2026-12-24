import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractFrames, fetchReel, NoMediaError, formatTime, isJunkTranscript, parseShowinfoTimes, readFrames, thinEvenly, transcribe } from '../src/media.ts';
import { run } from '../src/exec.ts';

test('formatTime gives m:ss and floors to whole seconds', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(5.6), '0:05');
  assert.equal(formatTime(65.9), '1:05');
  assert.equal(formatTime(600), '10:00');
});

test('thinEvenly never exceeds max, keeps first, last and order', () => {
  const items = Array.from({ length: 50 }, (_, i) => i);
  for (const max of [2, 3, 7, 32, 49]) {
    const out = thinEvenly(items, max);
    assert.ok(out.length <= max, `max ${max}`);
    assert.equal(out[0], 0);
    assert.equal(out.at(-1), 49);
    assert.deepEqual(out, [...out].sort((a, b) => a - b));
    assert.equal(new Set(out).size, out.length);
  }
});

test('thinEvenly returns a list within max unchanged, and the first item for max 1', () => {
  const items = ['a', 'b', 'c'];
  assert.equal(thinEvenly(items, 3), items);
  assert.equal(thinEvenly(items, 10), items);
  assert.deepEqual(thinEvenly(items, 1), ['a']);
});

test('readFrames reads frames.json into absolute paths with times', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify([{ file: '01.jpg', t: 0 }, { file: '02.jpg', t: 2.5 }]));
  assert.deepEqual(readFrames(dir), [
    { path: path.join(dir, 'frames', '01.jpg'), t: 0 },
    { path: path.join(dir, 'frames', '02.jpg'), t: 2.5 },
  ]);
});

test('readFrames falls back to the sorted jpgs with no times when frames.json is missing or unreadable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  assert.deepEqual(readFrames(dir), []);
  fs.mkdirSync(path.join(dir, 'frames'));
  fs.writeFileSync(path.join(dir, 'frames', '02.jpg'), 'b');
  fs.writeFileSync(path.join(dir, 'frames', '01.jpg'), 'a');
  const expected = [
    { path: path.join(dir, 'frames', '01.jpg'), t: null },
    { path: path.join(dir, 'frames', '02.jpg'), t: null },
  ];
  assert.deepEqual(readFrames(dir), expected);
  fs.writeFileSync(path.join(dir, 'frames.json'), '{not json');
  assert.deepEqual(readFrames(dir), expected);
});

test('isJunkTranscript flags empty, repeated and tiny output', () => {
  for (const junk of ['', '   ', 'ooooooooooooooooooooooooooooo', 'la la la la la la la la', '.', 'Oh.']) {
    assert.equal(isJunkTranscript(junk), true, JSON.stringify(junk));
  }
});

test('isJunkTranscript keeps real speech', () => {
  assert.equal(isJunkTranscript('Open your terminal and run claude with the dash p flag.'), false);
  assert.equal(isJunkTranscript('npm install zod'), false);
});

test('transcribe reports no speech when the video had no audio track', async () => {
  const result = await transcribe('/nonexistent/audio.wav', '/nonexistent', 'small');
  assert.deepEqual(result, { text: null, hasSpeech: false });
});

test('readFrames drops entries whose file is not a plain NN.jpg and nulls a non-numeric t', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify([
    { file: '../../x.jpg', t: 1 }, { file: '01.jpg', t: 'abc' }, { file: '02.jpg', t: 2 }, null, { t: 3 },
  ]));
  assert.deepEqual(readFrames(dir), [
    { path: path.join(dir, 'frames', '01.jpg'), t: null },
    { path: path.join(dir, 'frames', '02.jpg'), t: 2 },
  ]);
});

test('readFrames falls back to the jpg listing when frames.json has the wrong shape', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  fs.mkdirSync(path.join(dir, 'frames'));
  fs.writeFileSync(path.join(dir, 'frames', '01.jpg'), 'a');
  fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify({ file: '01.jpg' }));
  assert.deepEqual(readFrames(dir), [{ path: path.join(dir, 'frames', '01.jpg'), t: null }]);
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));

async function makeClip(dir: string, comment?: string): Promise<string> {
  const video = path.join(dir, 'video.mp4');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=6:size=320x240:rate=30', '-pix_fmt', 'yuv420p', video]);
  if (!comment) return video;
  const tagged = path.join(dir, 'tagged.mp4');
  await run('ffmpeg', ['-v', 'error', '-i', video, '-c', 'copy', '-metadata', `comment=${comment}`, tagged]);
  return tagged;
}

function checkFrames(dir: string, returned: string[]): number {
  const names = fs.readdirSync(path.join(dir, 'frames')).sort();
  assert.deepEqual(names, returned.map((f) => path.basename(f)));
  assert.deepEqual(names, names.map((_, i) => `${String(i + 1).padStart(2, '0')}.jpg`));
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'frames.json'), 'utf8')) as { file: string; t: number }[];
  assert.equal(list.length, names.length);
  assert.deepEqual(list.map((f) => f.file), names);
  assert.ok(list.every((f) => Number.isFinite(f.t)));
  assert.ok(list[0].t < 1);
  for (let i = 1; i < list.length; i++) assert.ok(list[i].t >= list[i - 1].t);
  return names.length;
}

test('extractFrames writes gap-free numbered jpgs with matching non-decreasing times', async () => {
  const dir = tmp();
  const frames = await extractFrames(await makeClip(dir), dir, 32);
  assert.ok(checkFrames(dir, frames) >= 2);
});

test('extractFrames keeps exactly maxFrames when thinning', async () => {
  const dir = tmp();
  const frames = await extractFrames(await makeClip(dir), dir, 2);
  assert.equal(frames.length, 2);
  assert.equal(checkFrames(dir, frames), 2);
});

test('extractFrames ignores showinfo-looking text in the video metadata', async () => {
  const dir = tmp();
  const frames = await extractFrames(await makeClip(dir, 'x showinfo pts_time:9.9'), dir, 32);
  assert.ok(checkFrames(dir, frames) >= 2);
});

async function withFakeWhisper(json: string | null, fn: (dir: string) => Promise<void>): Promise<void> {
  const bin = tmp();
  const payload = path.join(bin, 'payload.json');
  if (json !== null) fs.writeFileSync(payload, json);
  fs.writeFileSync(path.join(bin, 'whisper-cli'), `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-of" ] && d="$2"; shift; done\ncat '${payload}' > "$d.json"\n`, { mode: 0o755 });
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'audio.wav'), 'a');
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  try {
    await fn(dir);
  } finally {
    process.env.PATH = saved;
  }
  assert.equal(fs.existsSync(path.join(dir, 'audio.json')), false);
}

test('transcribe writes one [m:ss-m:ss] line per segment', async () => {
  const segments = [
    { offsets: { from: 0, to: 4200 }, text: ' Open your terminal and run claude.' },
    { offsets: { from: 65900, to: 70000 }, text: ' Then install zod with npm.' },
  ];
  await withFakeWhisper(JSON.stringify({ transcription: segments }), async (dir) => {
    const r = await transcribe(path.join(dir, 'audio.wav'), dir, 'small');
    assert.equal(r.hasSpeech, true);
    assert.equal(r.text, '[0:00-0:04] Open your terminal and run claude.\n[1:05-1:10] Then install zod with npm.');
    assert.equal(fs.readFileSync(path.join(dir, 'transcript.txt'), 'utf8'), r.text + '\n');
  });
});

test('transcribe keeps a segment with a newline on one line and skips segments without finite times', async () => {
  const segments = [
    { offsets: { from: 0, to: 3000 }, text: ' first line\n second   line here ' },
    { offsets: { from: 'x', to: 5000 }, text: 'bad start' },
    { offsets: { from: 4000, to: null }, text: 'bad end' },
    { offsets: { from: 5000, to: 8000 }, text: ' and a third one' },
  ];
  await withFakeWhisper(JSON.stringify({ transcription: segments }), async (dir) => {
    const r = await transcribe(path.join(dir, 'audio.wav'), dir, 'small');
    assert.equal(r.text, '[0:00-0:03] first line second line here\n[0:05-0:08] and a third one');
  });
});

test('transcribe reports no speech and writes no transcript for junk or a JSON without segments', async () => {
  for (const json of [JSON.stringify({ segments: [{ offsets: { from: 0, to: 1000 }, text: ' Oh.' }] }), JSON.stringify({ language: 'en' })]) {
    await withFakeWhisper(json, async (dir) => {
      assert.deepEqual(await transcribe(path.join(dir, 'audio.wav'), dir, 'small'), { text: null, hasSpeech: false });
      assert.equal(fs.existsSync(path.join(dir, 'transcript.txt')), false);
    });
  }
});

test('parseShowinfoTimes reads a frame line that follows a progress line ending in \\r', () => {
  const stderr = [
    '  Metadata:',
    '    comment         : x showinfo pts_time:9.9',
    '[Parsed_showinfo_1 @ 0x1] n:   0 pts:      0 pts_time:0       duration:    512',
    'frame=   11 fps=0.0 q=3.0 size=N/A time=00:00:17.23 bitrate=N/A speed=34.2x    \r[Parsed_showinfo_1 @ 0x1] n:   1 pts: 335360 pts_time:21.833333 duration:    512',
    '[Parsed_showinfo_1 @ 0x1] n:   2 pts: 665600 pts_time:43.5 duration:    512\r',
  ].join('\n');
  assert.deepEqual(parseShowinfoTimes(stderr), [0, 21.833333, 43.5]);
});

test('fetchReel saves a shared video link directly, and refuses errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  const sample = path.join(dir, 'sample.mp4');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=64x64:rate=10', sample]);
  const url = 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=123&signature=abc';
  const got = await fetchReel(url, path.join(dir, 'out'), async () => new Response(fs.readFileSync(sample), { headers: { 'content-type': 'video/mp4' } }));
  assert.equal(got.shortcode, 'dm-123');
  assert.equal(Math.round(got.durationSec!), 2);
  assert.deepEqual(fs.readFileSync(got.videoPath!), fs.readFileSync(sample));
  await assert.rejects(fetchReel(url, dir, async () => new Response('', { status: 403 })), /answered 403/);
});

async function picture(size: string): Promise<Buffer<ArrayBuffer>> {
  const file = path.join(tmp(), 'p.png');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=${size}`, '-frames:v', '1', file]);
  return Buffer.from(fs.readFileSync(file));
}
const sizeOf = async (file: string) => (await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', file])).stdout.trim();
const PHOTO = 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=123&signature=abc';

test('fetchReel turns a shared photo into one slide: a jpg, shrunk only when it is huge', async () => {
  for (const [size, want] of [['300x400', 'mjpeg,300,400'], ['3000x4000', 'mjpeg,1500,2000']] as const) {
    const dir = tmp();
    const body = await picture(size);
    const got = await fetchReel(PHOTO, dir, async () => new Response(body, { headers: { 'content-type': 'image/png' } }));
    assert.equal(got.videoPath, null);
    assert.equal(got.durationSec, null);
    assert.deepEqual(readFrames(dir), [{ path: path.join(dir, 'frames', '01.jpg'), t: null, slide: 'photo' }]);
    assert.equal(await sizeOf(path.join(dir, 'frames', '01.jpg')), want);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['frames', 'frames.json']);
  }
});

async function withFakeYtDlp(info: object, fn: (dir: string) => Promise<void>): Promise<void> {
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'info.json'), JSON.stringify(info));
  fs.writeFileSync(path.join(bin, 'yt-dlp'), `#!/bin/sh\ncat '${bin}/info.json'\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  try {
    await fn(tmp());
  } finally {
    process.env.PATH = saved;
  }
}
const cdn = (name: string) => `https://scontent-iad3-1.cdninstagram.com/${name}.jpg`;

test('fetchReel saves every slide of a pasted carousel in order, and marks the videos', async () => {
  const sizes: Record<string, string> = { a: '100x100', b: '200x100', c: '300x100' };
  const entries = [{ thumbnail: cdn('a'), formats: [] }, { thumbnail: cdn('b'), formats: [{}] }, { thumbnail: cdn('c') }];
  await withFakeYtDlp({ id: 'SC9', channel: 'al', description: 'cap', timestamp: 1, entries }, async (dir) => {
    const got = await fetchReel('https://www.instagram.com/p/SC9/', dir, async (u) =>
      new Response(await picture(sizes[path.basename(String(u), '.jpg')]!), { headers: { 'content-type': 'image/jpeg' } }));
    assert.deepEqual(got, { shortcode: 'SC9', author: 'al', caption: 'cap', postedAt: '1970-01-01T00:00:01.000Z', durationSec: null, videoPath: null });
    const frames = readFrames(dir);
    assert.deepEqual(frames.map((f) => f.slide), ['photo', 'video', 'photo']);
    assert.deepEqual(await Promise.all(frames.map((f) => sizeOf(f.path))), ['mjpeg,100,100', 'mjpeg,200,100', 'mjpeg,300,100']);
  });
});

test('fetchReel leaves a video of more than half an hour alone', async () => {
  await withFakeYtDlp({ id: 'L', duration: 1801, formats: [{}] }, (dir) => assert.rejects(fetchReel('https://www.tiktok.com/@a/video/12345', dir), /longer than 30 minutes/));
});

test('fetchReel never downloads a slide from outside Meta, and says when a post has nothing in it', async () => {
  const never: typeof fetch = async () => { throw new Error('must not be asked'); };
  for (const info of [{ id: 'S', thumbnail: 'https://evil.example/a.jpg' }, { id: 'S', thumbnail: 'http://x.cdninstagram.com/a.jpg' }, { id: 'S' }, { id: 'S', entries: [] }]) {
    await withFakeYtDlp(info, async (dir) => {
      await assert.rejects(fetchReel('https://www.instagram.com/p/S/', dir, never), NoMediaError);
    });
  }
});
