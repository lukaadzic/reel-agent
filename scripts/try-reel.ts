// Manual end-to-end check of the pipeline stages: node scripts/try-reel.ts <url>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const url = process.argv[2];
if (!url) {
  console.error('usage: node scripts/try-reel.ts <reel or post url>');
  process.exit(1);
}

// Set before any store call so loadConfig() never creates or reads ~/ReelBriefs.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'try-reel-'));
process.env.REELS_HOME = dir;
fs.symlinkSync(path.join(os.homedir(), 'ReelBriefs', 'models'), path.join(dir, 'models'));

const { loadConfig } = await import('../src/store.ts');
const { parseReelUrl } = await import('../src/url.ts');
const { fetchReel, extractAudio, transcribe, extractFrames, readFrames } = await import('../src/media.ts');
const { projectIndex, writeBrief } = await import('../src/brief.ts');

const parsed = parseReelUrl(url);
if (!parsed.ok) {
  console.error(`rejected: ${parsed.reason}`);
  process.exit(1);
}

const config = loadConfig();
const timings: [string, number][] = [];
async function stage<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const value = await fn();
  timings.push([name, (performance.now() - start) / 1000]);
  return value;
}

const fetched = await stage('fetch', () => fetchReel(parsed.url, dir));
const { videoPath } = fetched;   // null for a photo post, whose slides are saved by fetch
const audio = videoPath && await stage('audio', () => extractAudio(videoPath, dir));
const transcript = audio ? await stage('transcript', () => transcribe(audio, dir, config.whisperModel)) : { text: null, hasSpeech: false };
if (videoPath) await stage('frames', () => extractFrames(videoPath, dir, config.maxFrames));
const frames = readFrames(dir);
const brief = await stage('brief', () => writeBrief({
  author: fetched.author, caption: fetched.caption, durationSec: fetched.durationSec,
  transcript: transcript.text, frames, projects: projectIndex(config.projectsDir), model: config.briefModel,
}, dir));

for (const [name, s] of timings) console.log(`${name.padEnd(11)} ${s.toFixed(1)} s`);
console.log(`\nshortcode ${fetched.shortcode}, ${fetched.durationSec === null ? 'photo post' : `${fetched.durationSec.toFixed(1)} s`}, ${frames.length} frames, hasSpeech ${transcript.hasSpeech}`);
console.log(`\ntranscript:\n${transcript.text ?? '(no speech)'}\n`);
console.log(`title: ${brief.title}\nactionable: ${brief.actionable}\nappliesTo: ${brief.appliesTo.join(', ') || 'none'}\n`);
console.log(brief.briefMarkdown);
console.log(`\nfiles in ${dir}`);
