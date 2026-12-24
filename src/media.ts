import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { run } from './exec.ts';
import { home, isValidId } from './store.ts';
import { isMediaHost, parseReelUrl } from './url.ts';

// No video means a photo post: its slides are already in frames/, and there is nothing to listen to.
export interface Fetched {
  shortcode: string; author: string | null; caption: string | null;
  postedAt: string | null; durationSec: number | null; videoPath: string | null;
}

// slide is only set for photo posts. For a slide that is a video, the picture is just its cover.
export interface Frame { path: string; t: number | null; slide?: 'photo' | 'video' }

export class NoMediaError extends Error {}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

const MAX_BYTES = 500 * 1024 * 1024;
const MAX_SEC = 30 * 60;
// Big enough to read small text on a slide, small enough to send twenty of them.
const MAX_SIDE = 2000;

async function duration(videoPath: string): Promise<number> {
  const probe = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', videoPath]);
  const sec = Number.parseFloat(probe.stdout);
  if (!Number.isFinite(sec)) throw new Error('ffprobe reported no duration');
  return sec;
}

// Saves what is behind one of Meta's media links and says whether it is a picture.
async function download(url: string, file: string, http: typeof fetch): Promise<{ image: boolean }> {
  const res = await http(url, { signal: AbortSignal.timeout(3 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`Instagram's link answered ${res.status}`);
  let size = 0;
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), async function* (chunks: AsyncIterable<Buffer>) {
    for await (const c of chunks) {
      if ((size += c.length) > MAX_BYTES) throw new Error('the file is over 500 MB');
      yield c;
    }
  }, fs.createWriteStream(file));
  return { image: /^image\//.test(res.headers.get('content-type') ?? '') };
}

// Slides land where key frames go, so everything after this step reads a photo post the same way.
async function saveSlides(slides: { file: string; slide: 'photo' | 'video' }[], out: string): Promise<void> {
  const framesDir = path.join(out, 'frames');
  fs.rmSync(framesDir, { recursive: true, force: true });
  fs.mkdirSync(framesDir, { recursive: true });
  const frames = await Promise.all(slides.map(async ({ file, slide }, i) => {
    const name = `${String(i + 1).padStart(2, '0')}.jpg`;
    await run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-frames:v', '1', '-vf', `scale='min(${MAX_SIDE},iw)':'min(${MAX_SIDE},ih)':force_original_aspect_ratio=decrease`, '-q:v', '2', path.join(framesDir, name)]);
    fs.rmSync(file);
    return { file: name, t: null, slide };
  }));
  fs.writeFileSync(path.join(out, 'frames.json'), JSON.stringify(frames));
}

// The file itself, as Instagram hands it over with a share. The caption came with the message.
async function fetchFile(url: string, out: string, http: typeof fetch): Promise<Fetched> {
  const parsed = parseReelUrl(url);
  if (!parsed.ok) throw new Error(parsed.reason);
  const videoPath = path.join(out, 'video.mp4');
  const base = { shortcode: parsed.id, author: null, caption: null, postedAt: null };
  if ((await download(parsed.url, videoPath, http)).image) {
    await saveSlides([{ file: videoPath, slide: 'photo' }], out);
    return { ...base, durationSec: null, videoPath: null };
  }
  return { ...base, durationSec: await duration(videoPath), videoPath };
}

export async function fetchReel(url: string, dir: string, http: typeof fetch = fetch): Promise<Fetched> {
  const out = path.resolve(dir);
  fs.mkdirSync(out, { recursive: true });
  if (URL.canParse(url) && isMediaHost(new URL(url).hostname)) return fetchFile(url, out, http);
  // "--" keeps a URL from ever being read as a flag. No cookies, by design, and only sites it knows, never any page a link leads to. A photo has no video formats, which yt-dlp only accepts while it is not downloading.
  const { stdout } = await run('yt-dlp', ['--no-update', '--use-extractors', 'default,-generic', '--no-playlist', '--ignore-no-formats-error', '--dump-single-json', '--', url], { timeoutMs: 3 * 60_000 });
  const info = JSON.parse(stdout) as Record<string, unknown>;

  // The id comes from Instagram and ends up in folder names, so only accept id-shaped values.
  const shortcode = str(info.id);
  if (!shortcode || !isValidId(shortcode)) {
    throw new Error('yt-dlp reported no usable shortcode');
  }
  if (typeof info.duration === 'number' && info.duration > MAX_SEC) throw new NoMediaError('that video is longer than 30 minutes');
  const ts = typeof info.timestamp === 'number' ? new Date(info.timestamp * 1000) : null;
  const base = {
    shortcode,
    author: str(info.channel) ?? str(info.uploader),
    caption: str(info.description),
    postedAt: ts && !Number.isNaN(ts.getTime()) ? ts.toISOString() : null,
  };

  const slides = (Array.isArray(info.entries) ? info.entries : [info]) as { formats?: unknown[]; thumbnail?: unknown }[];
  if (!slides.length) throw new NoMediaError('there is no photo or video in that post');
  // ponytail: in a post of only videos, this is the first one. Join them if such posts turn out to matter.
  if (slides.every((s) => s.formats?.length)) {
    const infoPath = path.join(out, 'info.json');
    const videoPath = path.join(out, 'video.mp4');
    fs.writeFileSync(infoPath, stdout);
    await run('yt-dlp', ['--no-update', '--playlist-items', '1', '--merge-output-format', 'mp4', '-o', path.join(out, 'video.%(ext)s'), '--load-info-json', infoPath], { timeoutMs: 3 * 60_000 });
    fs.rmSync(infoPath);
    if (!fs.existsSync(videoPath)) throw new Error('yt-dlp finished but wrote no video.mp4');
    return { ...base, durationSec: await duration(videoPath), videoPath };
  }
  // A photo's full-size version is what yt-dlp calls the thumbnail.
  const files = await Promise.all(slides.map(async (s, i) => {
    const link = str(s.thumbnail);
    if (!link || !URL.canParse(link) || new URL(link).protocol !== 'https:' || !isMediaHost(new URL(link).hostname)) throw new NoMediaError('I can\'t get a picture out of that post');
    const file = path.join(out, `slide-${i + 1}`);
    if (!(await download(link, file, http)).image) throw new NoMediaError('I can\'t get a picture out of that post');
    return { file, slide: s.formats?.length ? 'video' as const : 'photo' as const };
  }));
  await saveSlides(files, out);
  return { ...base, durationSec: null, videoPath: null };
}

export async function extractAudio(videoPath: string, dir: string): Promise<string> {
  const audioPath = path.join(path.resolve(dir), 'audio.wav');
  fs.rmSync(audioPath, { force: true });
  const probe = await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', videoPath]);
  // No audio track is not a failure: no file is written and transcribe() reports no speech.
  if (!probe.stdout.trim()) return audioPath;
  await run('ffmpeg', ['-v', 'error', '-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', audioPath]);
  return audioPath;
}

export function formatTime(sec: number): string {
  const whole = Math.floor(sec);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function thinEvenly<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  if (max <= 1) return items.slice(0, 1);
  return Array.from({ length: max }, (_, i) => items[Math.round((i * (items.length - 1)) / (max - 1))]);
}

// A frame at every scene change, never closer than 0.8 s, and at least one every 2.5 s.
// The commas inside the expression are escaped for ffmpeg's filter parser; no shell is involved.
const FRAME_FILTER = "select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,0.8)*(gt(scene\\,0.1)+gte(t-prev_selected_t\\,2.5))',showinfo";

// Only real showinfo frame lines count: a video's metadata can echo "showinfo" and "pts_time:" too.
// ffmpeg's progress line ends in \r, not \n, so it can sit in front of a frame line: split on both.
export function parseShowinfoTimes(stderr: string): number[] {
  return stderr.split(/\r\n|\r|\n/).flatMap((l) => {
    const m = /^\[Parsed_showinfo_\d+ @ [^\]]+\] n:\s*\d+ .*?pts_time:(-?[\d.]+)/.exec(l);
    return m ? [Number(m[1])] : [];
  });
}

export async function extractFrames(videoPath: string, dir: string, maxFrames: number): Promise<string[]> {
  const out = path.resolve(dir);
  const framesDir = path.join(out, 'frames');
  fs.rmSync(framesDir, { recursive: true, force: true });
  fs.mkdirSync(framesDir, { recursive: true });
  const { stderr } = await run('ffmpeg', ['-v', 'info', '-nostats', '-y', '-i', videoPath, '-vf', FRAME_FILTER, '-fps_mode', 'vfr', '-q:v', '3', path.join(framesDir, '%03d.jpg')]);
  const parsed = parseShowinfoTimes(stderr);
  // Numeric sort: past 999 frames the names grow to four digits and a string sort misorders them.
  const files = fs.readdirSync(framesDir).filter((f) => f.endsWith('.jpg')).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  // A mismatch would repeat on every retry, so untimed frames beat a reel that can never finish.
  const times: (number | null)[] = parsed.length === files.length ? parsed : files.map(() => null);
  const kept = thinEvenly(files.map((file, i) => ({ file, t: times[i] })), maxFrames);
  for (const f of files) if (!kept.some((k) => k.file === f)) fs.rmSync(path.join(framesDir, f));
  const frames = kept.map((k, i) => {
    const file = `${String(i + 1).padStart(2, '0')}.jpg`;
    fs.renameSync(path.join(framesDir, k.file), path.join(framesDir, file));
    return { file, t: k.t };
  });
  fs.writeFileSync(path.join(out, 'frames.json'), JSON.stringify(frames));
  return frames.map((f) => path.join(framesDir, f.file));
}

export const frameLabel = ({ t, slide }: Frame, i: number): string =>
  slide ? `Slide ${i + 1}${slide === 'video' ? ' (a video, this is only its cover)' : ''}` : `Frame ${i + 1}${t === null ? '' : ` at ${formatTime(t)}`}`;

export function readFrames(dir: string): Frame[] {
  const framesDir = path.join(path.resolve(dir), 'frames');
  try {
    const list: unknown = JSON.parse(fs.readFileSync(path.join(path.resolve(dir), 'frames.json'), 'utf8'));
    if (Array.isArray(list)) {
      // frames.json is data on disk: only plain jpg names are allowed to become paths.
      return list.flatMap((f: { file?: unknown; t?: unknown; slide?: unknown } | null): Frame[] =>
        typeof f?.file === 'string' && /^\d+\.jpg$/.test(f.file)
          ? [{ path: path.join(framesDir, f.file), t: typeof f.t === 'number' && Number.isFinite(f.t) ? f.t : null, ...(f.slide === 'photo' || f.slide === 'video' ? { slide: f.slide } : {}) }]
          : []);
    }
  } catch {
    // Missing or unreadable frames.json: show the frames without times.
  }
  try {
    return fs.readdirSync(framesDir).filter((f) => f.endsWith('.jpg')).sort().map((f) => ({ path: path.join(framesDir, f), t: null }));
  } catch {
    return [];
  }
}

// Whisper turns music into "ooooo" or one repeated word, so a transcript needs real variety to count.
export function isJunkTranscript(text: string): boolean {
  const words = text.toLowerCase().match(/\p{L}{2,}/gu) ?? [];
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  if (counts.size < 2) return true;
  return Math.max(...counts.values()) / words.length > 0.6;
}

export async function transcribe(audioPath: string, dir: string, model: string): Promise<{ text: string | null; hasSpeech: boolean }> {
  const out = path.resolve(dir);
  const transcriptPath = path.join(out, 'transcript.txt');
  fs.rmSync(transcriptPath, { force: true });
  if (!fs.existsSync(audioPath)) return { text: null, hasSpeech: false };
  const rawPath = path.join(out, `${path.basename(audioPath, path.extname(audioPath))}.json`);
  try {
    // The voice detector skips music and silence, where Whisper would make words up.
    const models = path.join(home(), 'models');
    await run('whisper-cli', ['-np', '-m', path.join(models, model), '--vad', '-vm', path.join(models, 'ggml-silero-v5.1.2.bin'), '-l', 'auto', '-oj', '-of', rawPath.slice(0, -'.json'.length), '-f', audioPath], { timeoutMs: 10 * 60_000 });
    const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8')) as { transcription?: unknown };
    const segments = (Array.isArray(raw.transcription) ? raw.transcription : [])
      .filter((s): s is { offsets: { from: number; to: number }; text: unknown } => Number.isFinite(s?.offsets?.from) && Number.isFinite(s?.offsets?.to))
      .map((s) => ({ start: s.offsets.from / 1000, end: s.offsets.to / 1000, text: String(s.text ?? '').replace(/\s+/g, ' ').trim() }));
    if (isJunkTranscript(segments.map((s) => s.text).join(' '))) return { text: null, hasSpeech: false };
    const text = segments.map((s) => `[${formatTime(s.start)}-${formatTime(s.end)}] ${s.text}`).join('\n');
    fs.writeFileSync(transcriptPath, text + '\n');
    return { text, hasSpeech: true };
  } finally {
    fs.rmSync(rawPath, { force: true });
  }
}
