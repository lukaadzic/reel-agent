import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOCK_STALE_MS } from './types.ts';
import type { Config, Meta } from './types.ts';

const DEFAULTS: Config = {
  inboxPath: null,
  projectsDir: path.join(os.homedir(), 'Projects'),
  whisperModel: 'ggml-large-v3-turbo-q5_0.bin',
  maxFrames: 32,
  briefModel: 'sonnet',
  spamEmail: null,
};

export function home(): string {
  const dir = process.env.REELS_HOME ?? path.join(os.homedir(), 'ReelBriefs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Ids end up in file paths, so refuse anything that could climb out of reels/.
export function isValidId(id: string): boolean {
  return /^[A-Za-z0-9_.-]+$/.test(id) && id !== '.' && id !== '..';
}

export function reelDir(id: string): string {
  if (!isValidId(id)) throw new Error(`bad reel id: ${id}`);
  return path.join(home(), 'reels', id);
}

function writeAtomic(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function loadConfig(): Config {
  const file = readJson(path.join(home(), 'config.json'));
  return { ...DEFAULTS, ...(file && typeof file === 'object' ? file : {}) };
}

export function saveConfig(change: Partial<Config>): void {
  const file = path.join(home(), 'config.json');
  const now = readJson(file);
  writeAtomic(file, JSON.stringify({ ...(now && typeof now === 'object' ? now : {}), ...change }, null, 2));
  fs.chmodSync(file, 0o600);
}

export function newMeta(id: string, url: string, now: Date): Meta {
  return {
    id, url, shortcode: null, author: null, caption: null, postedAt: null,
    addedAt: now.toISOString(), durationSec: null,
    status: 'queued', stage: 'fetch', attempts: 0, nextAttemptAt: null, error: null,
    hasSpeech: null, title: null, appliesTo: [], actionable: null, note: null,
  };
}

export function readMeta(id: string): Meta | null {
  const meta = readJson(path.join(reelDir(id), 'meta.json')) as Meta | null;
  return meta && typeof meta === 'object' && meta.id === id ? meta : null;
}

export function writeMeta(meta: Meta): void {
  const dir = reelDir(meta.id);
  fs.mkdirSync(dir, { recursive: true });
  writeAtomic(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
}

export function listMetas(): Meta[] {
  let ids: string[];
  try {
    ids = fs.readdirSync(path.join(home(), 'reels'));
  } catch {
    return [];
  }
  const metas: Meta[] = [];
  for (const id of ids) {
    try {
      const meta = readMeta(id);
      if (meta) metas.push(meta);
    } catch {
      // A folder whose name is not a valid id is not ours.
    }
  }
  return metas.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

export function removeReel(id: string): void {
  fs.rmSync(reelDir(id), { recursive: true, force: true });
}

export function readSeen(): Record<string, string> {
  const seen = readJson(path.join(home(), 'seen.json'));
  return seen && typeof seen === 'object' ? (seen as Record<string, string>) : {};
}

export function markSeen(url: string, id: string): void {
  writeAtomic(path.join(home(), 'seen.json'), JSON.stringify({ ...readSeen(), [url]: id }, null, 2));
}

function readInboxState(): { lines?: unknown; error?: unknown } | null {
  return readJson(path.join(home(), 'inbox.json')) as { lines?: unknown; error?: unknown } | null;
}

// How many inbox lines earlier runs have already seen; only newer lines may revive a failed reel.
export function readInboxLines(): number {
  const lines = readInboxState()?.lines;
  return typeof lines === 'number' ? lines : 0;
}

// Why the last inbox read failed, or null when it worked. Files from before this field have none.
export function readInboxError(): string | null {
  const error = readInboxState()?.error;
  return typeof error === 'string' ? error : null;
}

export function writeInboxState(lines: number, error: string | null): void {
  writeAtomic(path.join(home(), 'inbox.json'), JSON.stringify({ lines, error }));
}

// One JSON object per line, so lines with tabs or odd characters stay unambiguous.
function rejectedLines(): string[] {
  try {
    return fs.readFileSync(path.join(home(), 'rejected.log'), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

export function logRejected(line: string, reason: string): void {
  const known = rejectedLines().some((l) => (JSON.parse(l) as { line: string }).line === line);
  if (!known) fs.appendFileSync(path.join(home(), 'rejected.log'), JSON.stringify({ line, reason }) + '\n');
}

export function rejectedCount(): number {
  return rejectedLines().length;
}

// True when the lock directory may be taken over: its owner is gone, or it has no readable owner and is old.
function lockIsStale(lock: string): boolean {
  let pid = Number.NaN;
  try {
    pid = Number.parseInt(fs.readFileSync(path.join(lock, 'pid'), 'utf8'), 10);
  } catch {
    // No pid file yet (the owner is between mkdir and write) or a lock from before pid files.
  }
  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0);
      return false;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ESRCH';
    }
  }
  try {
    return Date.now() - fs.statSync(lock).mtimeMs >= LOCK_STALE_MS;
  } catch {
    return false;
  }
}

function acquireLock(lock: string): boolean {
  try {
    fs.mkdirSync(lock);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || !lockIsStale(lock)) return false;
    try {
      fs.rmSync(lock, { recursive: true, force: true });
      fs.mkdirSync(lock);
    } catch {
      return false;
    }
  }
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  return true;
}

export async function withLock<T>(fn: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
  const lock = path.join(home(), '.lock');
  if (!acquireLock(lock)) return { ran: false };
  try {
    return { ran: true, value: await fn() };
  } finally {
    // A run that outlived its lock must not remove the lock of whoever took over.
    try {
      if (fs.readFileSync(path.join(lock, 'pid'), 'utf8') === String(process.pid)) fs.rmSync(lock, { recursive: true, force: true });
    } catch {
      // Already gone.
    }
  }
}
