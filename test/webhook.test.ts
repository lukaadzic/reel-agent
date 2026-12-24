import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Chat, chatDir, defaultDeps } from '../src/chat.ts';
import type { Fetch } from '../src/channel.ts';
import { newMeta } from '../src/store.ts';
import { readHook, registerAddress, serveHook, subscribe, writeHook } from '../src/webhook.ts';

const VIDEO = 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=123&signature=abc';
const hook = { appId: '5', appSecret: 's3cret', verifyToken: 'tok', callback: null };
let server: Server;
let base = '';

beforeEach(async () => {
  process.env.REELS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-hook-'));
  account('1');
  server = serveHook(hook, 0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/instagram`;
});
afterEach(() => server.close());

const account = (ownerId: string | null) =>
  fs.writeFileSync(path.join(process.env.REELS_HOME!, 'instagram.json'), JSON.stringify({ token: 't', id: '9', username: 'a', owner: 'robin', ownerId, since: 0 }));
const delivery = (message: object, sender = '1') =>
  JSON.stringify({ object: 'instagram', entry: [{ id: '9', time: 1, messaging: [{ sender: { id: sender }, recipient: { id: '9' }, timestamp: 5, message }] }] });
const reel = { mid: 'm1', attachments: [{ type: 'ig_reel', payload: { reel_video_id: '7', title: 'Try this repo', url: VIDEO } }] };
const post = async (body: string, secret = hook.appSecret) =>
  (await fetch(base, { method: 'POST', body, headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` } })).status;
const inbox = () => {
  const f = path.join(chatDir(), 'in.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>) : [];
};

test('Meta can verify the address, and only with the right token', async () => {
  const ask = (token: string, challenge: string) => fetch(`${base}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=${challenge}`);
  assert.equal(await (await ask('tok', '42')).text(), '42');
  assert.equal((await ask('nope', '42')).status, 403);
  assert.equal((await ask('tok', '<script>')).status, 403);
  assert.equal((await fetch(new URL('/', base))).status, 404);
  const privacy = await fetch(new URL('/privacy', base));
  assert.match(privacy.headers.get('content-type')!, /^text\/html/);
  assert.match(await privacy.text(), /privacy policy/);
});

test('a signed reel from the owner is queued with its caption', async () => {
  assert.equal(await post(delivery(reel)), 200);
  assert.deepEqual(inbox(), [{ id: 'm1', chat: '1', ts: 5, text: '', shared: VIDEO, caption: 'Try this repo' }]);
});

test('a shared photo post is queued like a reel', async () => {
  assert.equal(await post(delivery({ mid: 'm9', attachments: [{ type: 'ig_post', payload: { ig_post_media_id: '8', title: 'Ten tips', url: VIDEO } }] })), 200);
  assert.deepEqual(inbox(), [{ id: 'm9', chat: '1', ts: 5, text: '', shared: VIDEO, caption: 'Ten tips' }]);
});

test('a forged delivery, a stranger, and typed text never reach the queue', async () => {
  assert.equal(await post(delivery(reel), 'wrong'), 403);
  assert.equal((await fetch(base, { method: 'POST', body: delivery(reel) })).status, 403);
  assert.equal(await post(delivery(reel, '66')), 200);
  assert.equal(await post(delivery({ mid: 'm2', text: 'yes' })), 200);
  assert.deepEqual(inbox(), []);
});

test('a delivery that comes before the owner is known is refused so Meta sends it again', async () => {
  account(null);
  assert.equal(await post(delivery(reel)), 503);
  assert.deepEqual(inbox(), []);
});

test('from delivery to agent: a repeat runs once, and an unreadable share gets an answer', async () => {
  const added: unknown[] = [];
  const chat = new Chat({
    ...defaultDeps,
    addReel: async (url, caption) => {
      added.push([url, caption]);
      return { ok: true, meta: newMeta('dm-123', url, new Date()), brief: null };
    },
  });
  await post(delivery(reel));
  await post(delivery(reel));
  await post(delivery({ mid: 'm3', is_unsupported: true }));
  await chat.tick();
  assert.deepEqual(added, [[VIDEO, 'Try this repo']]);
  const out = path.join(chatDir(), 'out');
  const said = fs.readdirSync(out).sort().map((f) => (JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')) as { text: string }).text);
  assert.equal(said.filter((s) => s === 'Having a look now.').length, 1);
  assert.equal(said.filter((s) => s.endsWith('paste it here instead.')).length, 1);
});

test('subscribing asks Meta to push messages for the agent account', async () => {
  const asked: string[] = [];
  await subscribe(async (input, init) => (asked.push(`${init!.method} ${String(input)}`), Response.json({ success: true })));
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /^POST \S+\/9\/subscribed_apps\?subscribed_fields=messages$/);
});

test('a new tunnel address is told to Meta once, and a failure is tried again', async () => {
  writeHook(hook);
  let address = 'https://one.example';
  let status = 200;
  const told: string[] = [];
  const http: Fetch = async (input, init) => {
    if (String(input).includes(':4040')) return Response.json({ tunnels: [{ public_url: address, config: { addr: 'http://127.0.0.1:8787' } }] });
    told.push((JSON.parse(String(init!.body)) as { callback_url: string }).callback_url);
    return Response.json({}, { status });
  };
  await registerAddress(http);
  await registerAddress(http);
  assert.deepEqual(told, ['https://one.example/instagram']);
  address = 'https://two.example';
  status = 500;
  await assert.rejects(registerAddress(http));
  assert.equal(readHook()!.callback, 'https://one.example/instagram');
  status = 200;
  assert.equal(await registerAddress(http), 'https://two.example/instagram');
});
