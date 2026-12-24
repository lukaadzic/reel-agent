import fs from 'node:fs';
import path from 'node:path';
import { BACKOFF_MS } from './types.ts';
import type { Meta, Stage } from './types.ts';
import {
  loadConfig, listMetas, logRejected, markSeen, newMeta, readInboxLines, readMeta, readSeen, reelDir, removeReel,
  withLock, writeInboxState, writeMeta,
} from './store.ts';
import { parseReelUrl } from './url.ts';
import { notify } from './notify.ts';
import { extractAudio, extractFrames, fetchReel, NoMediaError, readFrames, transcribe } from './media.ts';
import { projectIndex, writeBrief } from './brief.ts';
import type { BriefInput } from './brief.ts';

export interface Stages {
  fetchReel: typeof fetchReel;
  extractAudio: typeof extractAudio;
  extractFrames: typeof extractFrames;
  transcribe: typeof transcribe;
  projectIndex: typeof projectIndex;
  writeBrief: typeof writeBrief;
  notify: typeof notify;
}

export const defaultStages: Stages = {
  fetchReel, extractAudio, extractFrames, transcribe, projectIndex, writeBrief, notify,
};

export type Enqueued = { ok: true; meta: Meta; isNew: boolean } | { ok: false; reason: string };

// revive: sharing a failed reel again puts it back in the queue. ingestInbox turns it off for lines it has already seen.
export function enqueue(line: string, now: Date = new Date(), opts: { revive?: boolean; caption?: string | null } = {}): Enqueued {
  const parsed = parseReelUrl(line);
  if (!parsed.ok) {
    logRejected(line, parsed.reason);
    return { ok: false, reason: parsed.reason };
  }
  // The same post can arrive as /reel/X/ and /p/X/: both map to one folder.
  const known = readMeta(readSeen()[parsed.url] ?? parsed.id);
  if (known) {
    if (readSeen()[parsed.url] !== known.id) markSeen(parsed.url, known.id);
    if (known.status !== 'failed' || opts.revive === false) return { ok: true, meta: known, isNew: false };
    // parsed.url, not the old one: a signed video link expires, and this is the fresh one.
    const revived: Meta = { ...known, url: parsed.url, status: 'queued', attempts: 0, nextAttemptAt: null, error: null };
    writeMeta(revived);
    return { ok: true, meta: revived, isNew: false };
  }
  const meta: Meta = { ...newMeta(parsed.id, parsed.url, now), caption: opts.caption ?? null };
  writeMeta(meta);
  markSeen(parsed.url, meta.id);
  return { ok: true, meta, isNew: true };
}

const ORDER: Stage[] = ['fetch', 'audio', 'transcript', 'frames', 'brief'];

function readIfExists(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

// Called once the reel has been seen and heard, before the brief is written, so a caller need not wait for the brief.
export type OnWatched = (id: string, reel: BriefInput) => void;

export async function processReel(id: string, stages: Stages = defaultStages, now: Date = new Date(), onWatched?: OnWatched): Promise<Meta> {
  const found = readMeta(id);
  if (!found) throw new Error(`no such reel: ${id}`);
  let meta: Meta = found;
  const dir = reelDir(id);
  const config = loadConfig();
  const video = path.join(dir, 'video.mp4');
  const save = (patch: Partial<Meta>) => {
    meta = { ...meta, ...patch };
    writeMeta(meta);
  };

  // The process can die between deleting the video and saving the next stage.
  if ((meta.stage === 'audio' || meta.stage === 'frames') && !fs.existsSync(video)) save({ stage: 'fetch' });

  try {
    for (const stage of ORDER) {
      // Finished on an earlier try, or not needed: a photo post goes from fetch straight to the brief.
      if (stage !== meta.stage) continue;
      if (stage === 'fetch') {
        const f = await stages.fetchReel(meta.url, dir);
        const other = listMetas().find((m) => m.id !== id && m.shortcode === f.shortcode);
        if (other) {
          removeReel(id);
          markSeen(meta.url, other.id);
          return other;
        }
        save({ shortcode: f.shortcode, author: f.author, caption: f.caption ?? meta.caption, postedAt: f.postedAt, durationSec: f.durationSec, error: null, ...(f.videoPath ? { stage: 'audio' } : { stage: 'brief', hasSpeech: false }) });
      } else if (stage === 'audio') {
        await stages.extractAudio(video, dir);
        save({ stage: 'transcript', error: null });
      } else if (stage === 'transcript') {
        const r = await stages.transcribe(path.join(dir, 'audio.wav'), dir, config.whisperModel);
        save({ hasSpeech: r.hasSpeech, stage: 'frames', error: null });
      } else if (stage === 'frames') {
        await stages.extractFrames(video, dir, config.maxFrames);
        fs.rmSync(video, { force: true });
        // force: a video with no audio track never produced the wav
        fs.rmSync(path.join(dir, 'audio.wav'), { force: true });
        save({ stage: 'brief', error: null });
      } else {
        const reel: BriefInput = {
          author: meta.author,
          caption: meta.caption,
          durationSec: meta.durationSec,
          transcript: readIfExists(path.join(dir, 'transcript.txt')),
          frames: readFrames(dir),
          projects: stages.projectIndex(config.projectsDir),
          model: config.briefModel,
        };
        onWatched?.(id, reel);
        const result = await stages.writeBrief(reel, dir);
        save({
          title: result.title,
          appliesTo: result.appliesTo,
          actionable: result.actionable,
          status: result.actionable ? 'ready' : 'done',
          note: result.actionable ? null : 'nothing actionable',
          error: null, attempts: 0, nextAttemptAt: null,
        });
      }
    }
  } catch (err) {
    const attempts = meta.attempts + 1;
    const retry = !(err instanceof NoMediaError) && attempts <= BACKOFF_MS.length;
    save({
      attempts,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      status: retry ? 'queued' : 'failed',
      nextAttemptAt: retry ? new Date(now.getTime() + BACKOFF_MS[attempts - 1]).toISOString() : null,
    });
    if (!retry) await stages.notify(`Reel failed: ${meta.url}`);
    return meta;
  }
  await stages.notify(`${meta.actionable ? 'Brief ready' : 'Nothing actionable'}: ${meta.title}`);
  return meta;
}

const INBOX_TIMEOUT_MS = 15_000;
const INBOX_TIMEOUT_REASON = 'timed out after 15 s; macOS may be waiting for permission to read iCloud Drive';

// A blocked read keeps a libuv thread-pool thread until it returns, so after one timeout this process stops trying.
let inboxBlocked = false;

export function resetInboxBlocked(): void {
  inboxBlocked = false;
}

export function isInboxBlocked(): boolean {
  return inboxBlocked;
}

// Not synced yet or never created is the normal state before the first share: no lines.
async function readInbox(file: string, read: (file: string) => Promise<string>, timeoutMs: number): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      inboxBlocked = true;
      reject(new Error(INBOX_TIMEOUT_REASON));
    }, timeoutMs);
  });
  try {
    return await Promise.race([read(file), timeout]);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function ingestInbox(
  stages: Stages = defaultStages,
  now: Date = new Date(),
  inbox: { timeoutMs?: number; read?: (file: string) => Promise<string> } = {},
): Promise<{ ran: boolean; processed: number }> {
  const result = await withLock(async () => {
    const { inboxPath } = loadConfig();
    // Only lines appended since the last run may revive a failed reel; a shorter file means it was replaced.
    const seen = readInboxLines();
    if (!inboxBlocked) {
      try {
        const text = inboxPath ? await readInbox(inboxPath, inbox.read ?? ((f) => fs.promises.readFile(f, 'utf8')), inbox.timeoutMs ?? INBOX_TIMEOUT_MS) : '';
        const lines = text.split(/\r?\n/);
        if (lines.at(-1) === '') lines.pop();
        lines.forEach((line, i) => {
          if (line.trim()) enqueue(line, now, { revive: i >= seen });
        });
        writeInboxState(lines.length, null);
      } catch (err) {
        // An unreadable inbox must not stop queued reels from being processed.
        const reason = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').trim();
        console.error(`inbox unreadable: ${reason}`);
        writeInboxState(seen, reason);
      }
    }
    const due = listMetas()
      .filter((m) => m.status === 'queued' && (!m.nextAttemptAt || new Date(m.nextAttemptAt) <= now))
      .reverse();
    for (const m of due) await processReel(m.id, stages, now);
    return due.length;
  });
  return result.ran ? { ran: true, processed: result.value } : { ran: false, processed: 0 };
}

export function readBrief(id: string): string | null {
  try {
    return readIfExists(path.join(reelDir(id), 'brief.md'));
  } catch {
    return null;
  }
}

export async function addReel(
  url: string,
  opts: { waitMs?: number; stages?: Stages; caption?: string | null; onWatched?: OnWatched } = {},
): Promise<{ ok: true; meta: Meta; brief: string | null } | { ok: false; reason: string }> {
  const queued = enqueue(url, new Date(), { caption: opts.caption });
  if (!queued.ok) return queued;
  const { id } = queued.meta;
  const finished = (meta: Meta) => meta.status === 'ready' || meta.status === 'done';
  if (finished(queued.meta)) return { ok: true, meta: queued.meta, brief: readBrief(id) };

  const work = withLock(() => processReel(id, opts.stages ?? defaultStages, new Date(), opts.onWatched)).catch(() => ({ ran: false as const }));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), opts.waitMs ?? 45_000);
  });
  const outcome = await Promise.race([work, timeout]);
  clearTimeout(timer);
  // On timeout or a held lock the work continues (or waits for the next ingest); report where it stands.
  const meta = outcome !== 'timeout' && outcome.ran ? outcome.value : (readMeta(id) ?? queued.meta);
  return { ok: true, meta, brief: finished(meta) ? readBrief(meta.id) : null };
}
