import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { buildPlist } from '../src/service.ts';
import { download, PARTS, setup } from '../src/setup.ts';
import type { Io } from '../src/setup.ts';

let said: string[] = [];
const io: Io = { say: (t) => void said.push(t), ask: async () => '', secret: async () => '', open: async () => {}, copy: async () => {}, hand: () => {}, progress: () => {}, close: () => {} };
beforeEach(() => {
  process.env.REELS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-setup-'));
  said = [];
});

test('skips what is done, stops at what fails, and picks up there', async () => {
  const ran: string[] = [];
  let works = false;
  const part = (name: string, done: boolean, run = async () => void ran.push(name)) => ({ name, title: name, minutes: '1 min', done: () => done, run });
  const parts = [part('one', true), part('two', false, async () => { if (!works) throw new Error('no key'); ran.push('two'); }), part('three', false)];
  await assert.rejects(setup(io, undefined, parts), /^Error: two: no key\nTo try again: pnpm reels setup$/);
  assert.deepEqual(ran, []);
  works = true;
  await setup(io, undefined, parts);
  assert.deepEqual(ran, ['two', 'three']);
  await setup(io, 'one', parts);
  assert.equal(ran.at(-1), 'one');
  await assert.rejects(setup(io, 'four', parts), /pick one of: one, two, three/);
});

test('a speech model is only kept when it arrived whole', async () => {
  const body = 'model';
  const model = { file: 'm.bin', from: 'x/y', size: 5, sha256: createHash('sha256').update(body).digest('hex') };
  const http = (text: string) => (async () => new Response(text)) as typeof fetch;
  const file = path.join(process.env.REELS_HOME!, 'models', 'm.bin');
  await assert.rejects(download(model, () => {}, http('m0del')), /damaged/);
  assert.equal(fs.existsSync(file), false);
  await download(model, () => {}, http(body));
  assert.equal(fs.readFileSync(file, 'utf8'), body);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['m.bin']);
});

test('skipping the spam address changes nothing', async () => {
  await PARTS.find((p) => p.name === 'mail')!.run(io);
  assert.deepEqual(fs.readdirSync(process.env.REELS_HOME!), []);
});

test('the retry job runs without an inbox file and never as a loop', () => {
  const xml = buildPlist({ args: ['x'], periodic: true, inboxPath: null, logPath: '/l', pathEnv: '/bin' });
  assert.match(xml, /StartInterval/);
  assert.doesNotMatch(xml, /WatchPaths|KeepAlive/);
});

test('setup runs only what is needed and names the extras, which run when asked for', async () => {
  const ran: string[] = [];
  const part = (name: string, optional?: true) => ({ name, title: name, minutes: '1 min', ...(optional ? { optional } : {}), done: () => ran.includes(name), run: async () => void ran.push(name) });
  const parts = [part('one'), part('extra', true)];
  await setup(io, undefined, parts);
  assert.deepEqual(ran, ['one']);
  assert.match(said.join('\n'), /pnpm reels setup extra/);
  await setup(io, 'extra', parts);
  assert.deepEqual(ran, ['one', 'extra']);
  assert.deepEqual(PARTS.filter((p) => !p.optional).map((p) => p.name), ['tools', 'telegram']);
});
