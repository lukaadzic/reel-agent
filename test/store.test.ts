import { test, beforeEach } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  home, reelDir, loadConfig, newMeta, readMeta, writeMeta, listMetas, removeReel,
  readSeen, markSeen, logRejected, rejectedCount, withLock,
} from '../src/store.ts';

beforeEach(() => {
  process.env.REELS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-'));
});

const at = (iso: string) => new Date(iso);

test('loadConfig returns defaults with no file', () => {
  assert.deepEqual(loadConfig(), {
    inboxPath: null,
    projectsDir: path.join(os.homedir(), 'Projects'),
    whisperModel: 'ggml-large-v3-turbo-q5_0.bin',
    maxFrames: 32,
    briefModel: 'sonnet', spamEmail: null,
  });
});

test('loadConfig merges the file over defaults', () => {
  fs.writeFileSync(path.join(home(), 'config.json'), '{"maxFrames":6}');
  const c = loadConfig();
  assert.equal(c.maxFrames, 6);
  assert.equal(c.whisperModel, 'ggml-large-v3-turbo-q5_0.bin');
  assert.equal(c.inboxPath, null);
});

test('writeMeta then readMeta round-trips and creates the reel dir', () => {
  const m = newMeta('abc', 'https://www.instagram.com/reel/abc/', at('2026-12-23T10:00:00Z'));
  assert.equal(m.status, 'queued');
  assert.equal(m.stage, 'fetch');
  assert.equal(m.attempts, 0);
  writeMeta(m);
  assert.ok(fs.statSync(reelDir('abc')).isDirectory());
  assert.deepEqual(readMeta('abc'), m);
  assert.equal(readMeta('missing'), null);
});

test('listMetas is newest first and skips broken reels', () => {
  writeMeta(newMeta('old', 'https://www.instagram.com/reel/old/', at('2026-12-01T00:00:00Z')));
  writeMeta(newMeta('new', 'https://www.instagram.com/reel/new/', at('2026-12-20T00:00:00Z')));
  fs.mkdirSync(reelDir('trunc'), { recursive: true });
  fs.writeFileSync(path.join(reelDir('trunc'), 'meta.json'), '{"id":');
  fs.mkdirSync(reelDir('empty'), { recursive: true });
  assert.deepEqual(listMetas().map((m) => m.id), ['new', 'old']);
});

test('markSeen then readSeen round-trips', () => {
  assert.deepEqual(readSeen(), {});
  markSeen('https://www.instagram.com/reel/abc/', 'abc');
  markSeen('https://www.instagram.com/share/reel/TOK/', 'abc');
  assert.deepEqual(readSeen(), {
    'https://www.instagram.com/reel/abc/': 'abc',
    'https://www.instagram.com/share/reel/TOK/': 'abc',
  });
});

test('logRejected counts each distinct line once', () => {
  assert.equal(rejectedCount(), 0);
  logRejected('x', 'bad');
  logRejected('x', 'bad');
  assert.equal(rejectedCount(), 1);
  logRejected('y', 'bad');
  assert.equal(rejectedCount(), 2);
});

test('withLock: second call while held does not run, then runs after release', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const first = withLock(async () => { await gate; return 1; });
  assert.deepEqual(await withLock(async () => 2), { ran: false });
  release();
  assert.deepEqual(await first, { ran: true, value: 1 });
  assert.deepEqual(await withLock(async () => 3), { ran: true, value: 3 });
});

test('withLock reclaims a lock older than 15 minutes', async () => {
  const lock = path.join(home(), '.lock');
  fs.mkdirSync(lock);
  const old = new Date(Date.now() - 16 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  assert.deepEqual(await withLock(async () => 'ok'), { ran: true, value: 'ok' });
});

test('withLock reclaims at once a lock whose owner process is gone', async () => {
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const lock = path.join(home(), '.lock');
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), String(dead));
  assert.deepEqual(await withLock(async () => 'ok'), { ran: true, value: 'ok' });
});

test('withLock keeps a lock held by a live process however old it is', async () => {
  const lock = path.join(home(), '.lock');
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  const old = new Date(Date.now() - 16 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  assert.deepEqual(await withLock(async () => 'ok'), { ran: false });
  assert.ok(fs.existsSync(lock));
});

test('withLock removes the lock directory after a successful run', async () => {
  await withLock(async () => 1);
  assert.equal(fs.existsSync(path.join(home(), '.lock')), false);
});

test('withLock releases the lock when fn throws', async () => {
  await assert.rejects(withLock(async () => { throw new Error('boom'); }), /boom/);
  assert.deepEqual(await withLock(async () => 1), { ran: true, value: 1 });
});

test('removeReel deletes the folder', () => {
  writeMeta(newMeta('abc', 'https://www.instagram.com/reel/abc/', new Date()));
  removeReel('abc');
  assert.equal(fs.existsSync(reelDir('abc')), false);
});
