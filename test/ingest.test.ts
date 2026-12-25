import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addReel, enqueue, ingestInbox, processReel, readBrief, resetInboxBlocked } from '../src/ingest.ts';
import type { Stages } from '../src/ingest.ts';
import { NoMediaError } from '../src/media.ts';
import type { BriefInput } from '../src/brief.ts';
import { findOnPath } from '../src/exec.ts';
import { buildPlist } from '../src/service.ts';
import { home, readInboxError, readInboxLines, readMeta, readSeen, rejectedCount, reelDir, withLock, writeInboxState, writeMeta } from '../src/store.ts';
import { BACKOFF_MS } from '../src/types.ts';

beforeEach(() => {
  process.env.REELS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-'));
  resetInboxBlocked();
});

const URL1 = 'https://www.instagram.com/reel/AAA111/';
const URL2 = 'https://www.instagram.com/reel/BBB222/';
const t0 = new Date('2026-12-23T10:00:00Z');
const later = (from: Date, ms: number) => new Date(from.getTime() + ms);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakes(over: Partial<Stages> = {}, shortcode: (url: string) => string = () => 'SC1') {
  const calls: string[] = [];
  const notes: string[] = [];
  const briefInputs: BriefInput[] = [];
  const stages: Stages = {
    fetchReel: async (url, dir) => {
      calls.push('fetch');
      fs.mkdirSync(dir, { recursive: true });
      const videoPath = path.join(dir, 'video.mp4');
      fs.writeFileSync(videoPath, 'v');
      return { shortcode: shortcode(url), author: 'al', caption: 'cap', postedAt: null, durationSec: 15, videoPath };
    },
    extractAudio: async (_v, dir) => {
      calls.push('audio');
      fs.writeFileSync(path.join(dir, 'audio.wav'), 'a');
      return path.join(dir, 'audio.wav');
    },
    transcribe: async (_a, dir) => {
      calls.push('transcript');
      fs.writeFileSync(path.join(dir, 'transcript.txt'), 'hello there\n');
      return { text: 'hello there', hasSpeech: true };
    },
    extractFrames: async (_v, dir) => {
      calls.push('frames');
      fs.mkdirSync(path.join(dir, 'frames'));
      fs.writeFileSync(path.join(dir, 'frames', '01.jpg'), 'j');
      fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify([{ file: '01.jpg', t: 1.5 }]));
      return [path.join(dir, 'frames', '01.jpg')];
    },
    projectIndex: () => [],
    writeBrief: async (input, dir) => {
      calls.push('brief');
      briefInputs.push(input);
      fs.writeFileSync(path.join(dir, 'brief.md'), '# T1');
      return { title: 'T1', appliesTo: [], actionable: true, briefMarkdown: '# T1' };
    },
    notify: async (text) => {
      notes.push(text);
    },
    ...over,
  };
  return { stages, calls, notes, briefInputs };
}

function queue(url: string, now = t0) {
  const r = enqueue(url, now);
  assert.ok(r.ok);
  return r.meta.id;
}

test('happy path runs every stage once and notifies', async () => {
  const { stages, calls, notes, briefInputs } = fakes();
  const id = queue(URL1);
  const meta = await processReel(id, stages, t0);
  assert.equal(meta.status, 'ready');
  assert.equal(meta.stage, 'brief');
  assert.equal(meta.attempts, 0);
  assert.equal(meta.title, 'T1');
  assert.equal(meta.shortcode, 'SC1');
  assert.deepEqual(calls, ['fetch', 'audio', 'transcript', 'frames', 'brief']);
  assert.deepEqual(notes, ['Brief ready: T1']);
  assert.deepEqual(readMeta(id), meta);
  assert.equal(fs.existsSync(path.join(reelDir(id), 'video.mp4')), false);
  assert.equal(briefInputs[0].transcript, 'hello there\n');
  assert.deepEqual(briefInputs[0].frames, [{ path: path.join(reelDir(id), 'frames', '01.jpg'), t: 1.5 }]);
});

test('a brief with nothing actionable closes the reel as done', async () => {
  const { stages, notes } = fakes({
    writeBrief: async () => ({ title: 'T2', appliesTo: [], actionable: false, briefMarkdown: '# T2' }),
  });
  const meta = await processReel(queue(URL1), stages, t0);
  assert.equal(meta.status, 'done');
  assert.equal(meta.note, 'nothing actionable');
  assert.deepEqual(notes, ['Nothing actionable: T2']);
});

test('a failed brief retries from the brief stage without refetching', async () => {
  let fail = true;
  const { stages, calls } = fakes({
    writeBrief: async (_i, dir) => {
      calls.push('brief');
      if (fail) throw new Error('limit reached');
      fs.writeFileSync(path.join(dir, 'brief.md'), '# T1');
      return { title: 'T1', appliesTo: [], actionable: true, briefMarkdown: '# T1' };
    },
  });
  const id = queue(URL1);
  const first = await processReel(id, stages, t0);
  assert.equal(first.status, 'queued');
  assert.equal(first.stage, 'brief');
  assert.equal(first.attempts, 1);
  assert.equal(first.error, 'limit reached');
  assert.equal(first.nextAttemptAt, later(t0, 5 * 60_000).toISOString());
  assert.equal(fs.existsSync(path.join(reelDir(id), 'brief.md')), false);

  fail = false;
  calls.length = 0;
  const second = await processReel(id, stages, later(t0, 6 * 60_000));
  assert.deepEqual(calls, ['brief']);
  assert.equal(second.status, 'ready');
  assert.equal(second.attempts, 0);
  assert.equal(second.error, null);
});

test('fetch backs off 5 min, 1 h, 6 h, 24 h, then fails and notifies', async () => {
  const { stages, notes } = fakes({
    fetchReel: async () => {
      throw new Error('blocked');
    },
  });
  const id = queue(URL1);
  let now = t0;
  for (let i = 0; i < BACKOFF_MS.length; i++) {
    const m = await processReel(id, stages, now);
    assert.equal(m.status, 'queued');
    assert.equal(m.attempts, i + 1);
    assert.equal(m.stage, 'fetch');
    assert.equal(m.nextAttemptAt, later(now, BACKOFF_MS[i]).toISOString());
    now = new Date(m.nextAttemptAt!);
  }
  assert.deepEqual(BACKOFF_MS, [300_000, 3_600_000, 21_600_000, 86_400_000]);
  const last = await processReel(id, stages, now);
  assert.equal(last.status, 'failed');
  assert.equal(last.attempts, 5);
  assert.equal(last.nextAttemptAt, null);
  assert.deepEqual(notes, [`Reel failed: ${URL1}`]);
});

test('a post with nothing to look at fails at once', async () => {
  const { stages } = fakes({
    fetchReel: async () => {
      throw new NoMediaError('there is no photo or video in that post');
    },
  });
  const meta = await processReel(queue(URL1), stages, t0);
  assert.equal(meta.status, 'failed');
  assert.equal(meta.attempts, 1);
  assert.equal(meta.error, 'there is no photo or video in that post');
});

test('a photo post goes from its slides straight to the brief, also when the brief has to be tried again', async () => {
  let fail = true;
  const { stages, calls, briefInputs } = fakes({
    fetchReel: async (_url, dir) => {
      calls.push('fetch');
      fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify([{ file: '01.jpg', t: null, slide: 'photo' }]));
      return { shortcode: 'SC1', author: 'al', caption: 'cap', postedAt: null, durationSec: null, videoPath: null };
    },
    writeBrief: async (input, dir) => {
      calls.push('brief');
      briefInputs.push(input);
      if (fail) throw new Error('limit reached');
      fs.writeFileSync(path.join(dir, 'brief.md'), '# T1');
      return { title: 'T1', appliesTo: [], actionable: true, briefMarkdown: '# T1' };
    },
  });
  const id = queue(URL1);
  assert.equal((await processReel(id, stages, t0)).stage, 'brief');
  fail = false;
  const meta = await processReel(id, stages, later(t0, 6 * 60_000));
  assert.equal(meta.status, 'ready');
  assert.equal(meta.hasSpeech, false);
  assert.deepEqual(calls, ['fetch', 'brief', 'brief']);
  for (const b of briefInputs) assert.deepEqual(b.frames, [{ path: path.join(reelDir(id), 'frames', '01.jpg'), t: null, slide: 'photo' }]);
});

test('sharing a failed reel again revives it; other states are untouched', async () => {
  const bad = fakes({
    fetchReel: async () => {
      throw new NoMediaError('no media');
    },
  });
  const id = queue(URL1);
  await processReel(id, bad.stages, t0);
  const revived = enqueue(URL1, t0);
  assert.ok(revived.ok);
  assert.equal(revived.isNew, false);
  assert.equal(revived.meta.status, 'queued');
  assert.equal(revived.meta.attempts, 0);
  assert.equal(revived.meta.error, null);

  const good = fakes();
  await processReel(id, good.stages, t0);
  const again = enqueue(URL1, t0);
  assert.ok(again.ok);
  assert.equal(again.isNew, false);
  assert.equal(again.meta.status, 'ready');
  assert.deepEqual(readMeta(id), again.meta);
});

test('a second link to the same post collapses into the first reel', async () => {
  const { stages } = fakes();
  const first = await processReel(queue(URL1), stages, t0);
  const shareUrl = 'https://www.instagram.com/share/reel/TOK1/';
  const result = await processReel(queue(shareUrl), stages, t0);
  assert.equal(result.id, first.id);
  assert.equal(fs.existsSync(reelDir('TOK1')), false);
  assert.equal(readSeen()[shareUrl], first.id);
});

test('inbox: CRLF, blanks, duplicates and junk lines; reruns do nothing', async () => {
  const inbox = path.join(home(), 'inbox.txt');
  fs.writeFileSync(inbox, `${URL1}\r\n\r\n${URL1}\nnot a url\n${URL2}\n`);
  fs.writeFileSync(path.join(home(), 'config.json'), JSON.stringify({ inboxPath: inbox }));
  const { stages } = fakes({}, (url) => url.split('/').at(-2)!);
  assert.deepEqual(await ingestInbox(stages, t0), { ran: true, processed: 2 });
  assert.equal(rejectedCount(), 1);
  assert.deepEqual(await ingestInbox(stages, t0), { ran: true, processed: 0 });
  assert.equal(rejectedCount(), 1);
});

test('inbox: null, missing and empty files mean no work and no error', async () => {
  const { stages, calls } = fakes();
  assert.deepEqual(await ingestInbox(stages, t0), { ran: true, processed: 0 });
  const inbox = path.join(home(), 'inbox.txt');
  fs.writeFileSync(path.join(home(), 'config.json'), JSON.stringify({ inboxPath: inbox }));
  assert.deepEqual(await ingestInbox(stages, t0), { ran: true, processed: 0 });
  fs.writeFileSync(inbox, '');
  assert.deepEqual(await ingestInbox(stages, t0), { ran: true, processed: 0 });
  assert.deepEqual(calls, []);
});

test('ingest skips reels that are not due yet and runs them once they are', async () => {
  const { stages, calls } = fakes();
  const id = queue(URL1);
  writeMeta({ ...readMeta(id)!, nextAttemptAt: later(t0, 60_000).toISOString() });
  assert.deepEqual(await ingestInbox(stages, t0), { ran: true, processed: 0 });
  assert.deepEqual(calls, []);
  assert.deepEqual(await ingestInbox(stages, later(t0, 61_000)), { ran: true, processed: 1 });
  assert.equal(readMeta(id)!.status, 'ready');
});

test('ingest returns without work while another run holds the lock', async () => {
  const { stages, calls } = fakes();
  queue(URL1);
  const held = await withLock(() => ingestInbox(stages, t0));
  assert.ok(held.ran);
  assert.deepEqual(held.value, { ran: false, processed: 0 });
  assert.deepEqual(calls, []);
});

test('addReel returns the brief when done, or the queued meta after waitMs', async () => {
  const slow = fakes({
    writeBrief: async (_i, dir) => {
      await sleep(100);
      fs.writeFileSync(path.join(dir, 'brief.md'), '# T1');
      return { title: 'T1', appliesTo: [], actionable: true, briefMarkdown: '# T1' };
    },
  });
  const early = await addReel(URL1, { waitMs: 10, stages: slow.stages });
  assert.ok(early.ok);
  assert.equal(early.brief, null);
  assert.equal(early.meta.status, 'queued');
  await sleep(300);
  assert.equal(readMeta(early.meta.id)!.status, 'ready');

  const again = await addReel(URL1, { stages: slow.stages });
  assert.ok(again.ok);
  assert.equal(again.brief, '# T1');
  assert.equal(readBrief(again.meta.id), '# T1');

  const fast = fakes();
  const direct = await addReel(URL2, { waitMs: 2000, stages: fast.stages });
  assert.ok(direct.ok);
  assert.equal(direct.meta.status, 'ready');
  assert.equal(direct.brief, '# T1');
});

test('addReel rejects a bad link and readBrief tolerates a bad id', async () => {
  const r = await addReel('https://evil.com/reel/abc/');
  assert.equal(r.ok, false);
  assert.equal(readBrief('../x'), null);
  assert.equal(readBrief('nope'), null);
});

test('launchd plist values are XML-escaped', () => {
  const xml = buildPlist({
    args: ['/bin/node', '/x/cli.ts', 'ingest'], periodic: true,
    inboxPath: `/in/<b>&"c'/inbox.txt`,
    logPath: '/log',
    pathEnv: '/a:/b',
  });
  assert.ok(xml.includes('<string>/in/&lt;b&gt;&amp;&quot;c&apos;/inbox.txt</string>'));
  assert.ok(!xml.includes('<b>'));
});

function setInbox(content: string): string {
  const inbox = path.join(home(), 'inbox.txt');
  fs.writeFileSync(inbox, content);
  fs.writeFileSync(path.join(home(), 'config.json'), JSON.stringify({ inboxPath: inbox }));
  return inbox;
}

const noMedia = () => fakes({
  fetchReel: async () => {
    throw new NoMediaError('no media');
  },
});

test('a failed reel whose link stays in the inbox is not revived by later runs', async () => {
  setInbox(`${URL1}\n`);
  const bad = noMedia();
  let fetches = 0;
  const stages = { ...bad.stages, fetchReel: async (u: string, d: string) => { fetches++; return bad.stages.fetchReel(u, d); } };
  await ingestInbox(stages, t0);
  assert.equal(readMeta('AAA111')!.status, 'failed');
  await ingestInbox(stages, later(t0, 300_000));
  await ingestInbox(stages, later(t0, 600_000));
  assert.equal(readMeta('AAA111')!.status, 'failed');
  assert.equal(fetches, 1);
  assert.deepEqual(bad.notes, [`Reel failed: ${URL1}`]);
});

test('appending the same link again revives a failed reel', async () => {
  const inbox = setInbox(`${URL1}\n`);
  const bad = noMedia();
  await ingestInbox(bad.stages, t0);
  assert.equal(readMeta('AAA111')!.status, 'failed');
  fs.appendFileSync(inbox, `${URL1}\n`);
  const good = fakes();
  await ingestInbox(good.stages, later(t0, 300_000));
  assert.deepEqual(good.calls.slice(0, 1), ['fetch']);
  assert.equal(readMeta('AAA111')!.status, 'ready');
});

test('a rewritten, shorter inbox revives nothing but still processes new links', async () => {
  const inbox = setInbox(`${URL1}\nnot a url\nstill not a url\n`);
  const bad = noMedia();
  await ingestInbox(bad.stages, t0);
  assert.equal(readMeta('AAA111')!.status, 'failed');
  fs.writeFileSync(inbox, `${URL1}\n${URL2}\n`);
  const good = fakes({}, (url) => url.split('/').at(-2)!);
  await ingestInbox(good.stages, later(t0, 300_000));
  assert.equal(readMeta('AAA111')!.status, 'failed');
  assert.equal(readMeta('BBB222')!.status, 'ready');
});

test('an unreadable inbox is recorded, keeps the line count, and still processes queued reels', async () => {
  const inbox = setInbox(`${URL1}\n`);
  const { stages } = fakes();
  await ingestInbox(stages, t0);
  assert.equal(readInboxLines(), 1);
  assert.equal(readInboxError(), null);
  fs.rmSync(inbox);
  fs.mkdirSync(inbox);
  const id = queue(URL2);
  assert.deepEqual(await ingestInbox(fakes({}, () => 'SC2').stages, t0), { ran: true, processed: 1 });
  assert.equal(readMeta(id)!.status, 'ready');
  assert.equal(readInboxLines(), 1);
  assert.match(readInboxError()!, /EISDIR/);
});

test('a later successful inbox read clears the error', async () => {
  const inbox = setInbox(`${URL1}\n`);
  writeInboxState(0, 'timed out after 15 s');
  await ingestInbox(fakes().stages, t0);
  assert.equal(readInboxError(), null);
  assert.equal(readInboxLines(), 1);
  assert.ok(fs.existsSync(inbox));
});

test('an inbox.json with only lines still reads', () => {
  fs.writeFileSync(path.join(home(), 'inbox.json'), JSON.stringify({ lines: 4 }));
  assert.equal(readInboxLines(), 4);
  assert.equal(readInboxError(), null);
});

test('a read that never finishes times out, records why, processes queued reels, and is not retried', async () => {
  setInbox(`${URL1}\n`);
  let reads = 0;
  const hang = () => {
    reads++;
    return new Promise<string>(() => {});
  };
  const id = queue(URL2);
  const first = await ingestInbox(fakes({}, () => 'SC2').stages, t0, { timeoutMs: 10, read: hang });
  assert.deepEqual(first, { ran: true, processed: 1 });
  assert.equal(readMeta(id)!.status, 'ready');
  assert.equal(readInboxLines(), 0);
  assert.equal(readInboxError(), 'timed out after 15 s; macOS may be waiting for permission to read iCloud Drive');
  await ingestInbox(fakes().stages, t0, { timeoutMs: 10, read: hang });
  assert.equal(reads, 1);
  assert.equal(readMeta('AAA111'), null);
});

test('a reel past the audio stage with no video file is refetched', async () => {
  const { stages, calls } = fakes();
  const id = queue(URL1);
  writeMeta({ ...readMeta(id)!, stage: 'frames', durationSec: 15, shortcode: 'SC1' });
  const meta = await processReel(id, stages, t0);
  assert.equal(meta.status, 'ready');
  assert.equal(calls[0], 'fetch');
});

test('addReel returns the queued reel when the lock is already held', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const holder = withLock(() => gate);
  const r = await addReel(URL1, { stages: fakes().stages });
  assert.ok(r.ok);
  assert.equal(r.meta.status, 'queued');
  assert.equal(r.brief, null);
  release();
  await holder;
});

test('findOnPath returns the directory as written on PATH, without resolving symlinks', () => {
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'bin-'));
  fs.writeFileSync(path.join(real, 'mytool'), '#!/bin/sh\n', { mode: 0o755 });
  const link = `${real}-link`;
  fs.symlinkSync(real, link);
  assert.equal(findOnPath('mytool', `/nonexistent:${link}`), link);
  assert.equal(findOnPath('missingtool', link), null);
});
